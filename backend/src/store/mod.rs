pub mod access;
pub mod actions;
pub mod calendar;
pub mod comments;
pub mod documents;
pub mod links;
pub mod mirrors;
pub mod nodes;
pub mod tasks;
#[cfg(test)]
mod tests;
pub mod trash;

use crate::domain::{
    Error, Result,
    auth::{self, Credentials},
};
use rusqlite::{Connection, OpenFlags};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::sync::{Semaphore, broadcast, mpsc, oneshot};

type Job = Box<dyn FnOnce(&mut Connection) + Send>;
const READERS: usize = 4;

#[derive(Clone, Debug)]
pub struct ChangeEvent {
    pub owner: String,
    pub node: Option<String>,
    pub source: String,
}

#[derive(Clone)]
pub struct Store {
    pub uploads: PathBuf,
    pub events: broadcast::Sender<ChangeEvent>,
    writer: mpsc::Sender<Job>,
    pool: Arc<Mutex<Vec<Connection>>>,
    permits: Arc<Semaphore>,
}

fn initialize(db: &mut Connection, admin: Option<Credentials>) -> Result<()> {
    db.execute_batch(
        "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;",
    )?;
    let tx = db.transaction()?;
    tx.execute_batch(
        "CREATE VIRTUAL TABLE temp.probe USING fts5(body, tokenize='trigram');
        INSERT INTO probe VALUES ('离线中文搜索测试');",
    )?;
    let count: i64 = tx.query_row(
        "SELECT count(*) FROM probe WHERE probe MATCH ?1",
        ["中文搜索"],
        |row| row.get(0),
    )?;
    if count != 1 {
        return Err(Error::Invalid("FTS5 trigram 中文查询自检失败"));
    }
    tx.execute_batch("DROP TABLE temp.probe;")?;
    let upgrade_trash = !tx.table_exists(None, "trash_members")?;
    tx.execute_batch(include_str!("schema.sql"))?;
    if upgrade_trash {
        trash::migrate(&tx)?;
    }
    let upgrade_writing_font = tx.query_row(
        "SELECT instr(sql, 'zhenkai') = 0 FROM sqlite_schema WHERE name='user_preferences'",
        [],
        |row| row.get::<_, bool>(0),
    )?;
    if upgrade_writing_font {
        tx.execute_batch(
            "CREATE TABLE user_preferences_new (
                user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                writing_font TEXT NOT NULL CHECK (writing_font IN ('zhenkai', 'wenkai', 'courier', 'system'))
             );
             INSERT INTO user_preferences_new SELECT user_id, writing_font FROM user_preferences;
             DROP TABLE user_preferences;
             ALTER TABLE user_preferences_new RENAME TO user_preferences;",
        )?;
    }
    let configured: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE role='admin')",
        [],
        |r| r.get(0),
    )?;
    if !configured {
        let admin = admin.ok_or(Error::Invalid(
            "首次启动请设置 FLOWCORE_ADMIN_USER 和 FLOWCORE_ADMIN_PASS",
        ))?;
        let username = auth::name(&admin.username)?;
        let hash = auth::password_hash(&admin.password)?;
        // Promote only the P0 sentinel in place. Its primary key owns the old tree.
        if tx.execute("UPDATE users SET username=?1,display_name=?1,password_hash=?2,role='admin',updated_at=unixepoch()
            WHERE id='local' AND password_hash='!'",[username,&hash])?==0 {
            tx.execute("INSERT INTO users(id,username,display_name,password_hash,role,created_at,updated_at)
                VALUES (?1,?2,?2,?3,'admin',unixepoch(),unixepoch())",
                rusqlite::params![uuid::Uuid::now_v7().to_string(),username,hash])?;
        }
    }
    // Never convert a pre-existing account or re-enable a disabled trial on restart.
    tx.execute(
        "INSERT INTO users(id,username,display_name,role,password_hash,created_at,updated_at)
         VALUES(?1,'test','试用账号','user',?2,unixepoch(),unixepoch())
         ON CONFLICT(username) DO NOTHING",
        rusqlite::params![uuid::Uuid::now_v7().to_string(), auth::TRIAL_MARKER],
    )?;
    tx.execute_batch("DELETE FROM sessions WHERE expires_at<=unixepoch();DELETE FROM share_grants WHERE expires_at<=unixepoch();")?;
    tx.commit()?;
    tracing::info!("FTS5 trigram 中文查询自检通过");
    Ok(())
}

impl Store {
    pub fn open(path: &Path, admin: Option<Credentials>) -> Result<Self> {
        let mut db = Connection::open(path)?;
        let uploads = path.with_file_name("uploads");
        std::fs::create_dir_all(&uploads)?;
        initialize(&mut db, admin)?;
        let mut pool = Vec::with_capacity(READERS);
        for _ in 0..READERS {
            let reader = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            reader.execute_batch(
                "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA query_only=ON;",
            )?;
            pool.push(reader);
        }
        let (writer, mut queue) = mpsc::channel::<Job>(256);
        std::thread::Builder::new()
            .name("flowcore-writer".into())
            .spawn(move || {
                while let Some(job) = queue.blocking_recv() {
                    job(&mut db);
                }
            })
            .map_err(|_| Error::Unavailable)?;
        Ok(Self {
            uploads,
            events: broadcast::channel(256).0,
            writer,
            pool: Arc::new(Mutex::new(pool)),
            permits: Arc::new(Semaphore::new(READERS)),
        })
    }

    pub async fn write<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (tx, rx) = oneshot::channel();
        self.writer
            .send(Box::new(move |db| {
                let run = || {
                    let transaction = db.transaction()?;
                    let value = f(&transaction)?;
                    transaction.commit()?;
                    Ok(value)
                };
                let _ = tx.send(run());
            }))
            .await
            .map_err(|_| Error::Unavailable)?;
        rx.await.map_err(|_| Error::Unavailable)?
    }

    // Notify only after commit. Subscribers read through their own fresh access
    // scope, never from a payload supplied by another user.
    pub async fn edit<T: Send + 'static>(
        &self,
        access: access::Access,
        node: Option<String>,
        source: String,
        f: impl FnOnce(&access::Workspace<'_>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (value, owner) = self
            .write(move |db| {
                let scope = access.scope(db, true)?;
                let value = f(&scope)?;
                Ok((value, scope.owner))
            })
            .await?;
        let _ = self.events.send(ChangeEvent {
            owner,
            node,
            source,
        });
        Ok(value)
    }

    pub async fn read<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let permit = self
            .permits
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Error::Unavailable)?;
        let pool = self.pool.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let db = pool.lock().unwrap().pop().ok_or(Error::Unavailable)?;
            // Keep authorization and the requested data in the same snapshot.
            let result = db
                .unchecked_transaction()
                .map_err(Error::from)
                .and_then(|tx| f(&tx));
            pool.lock().unwrap().push(db);
            result
        })
        .await
        .map_err(|_| Error::Unavailable)?
    }
}
