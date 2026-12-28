use super::{Store, initialize, nodes::*, trash};
use crate::domain::*;
use rusqlite::Connection;

use super::access::Workspace;
fn credentials() -> Option<auth::Credentials> {
    Some(auth::Credentials {
        username: "owner".into(),
        password: "test password".into(),
    })
}
fn scope(db: &Connection) -> Workspace<'_> {
    Workspace::personal(
        db,
        db.query_row("SELECT id FROM users WHERE role='admin'", [], |r| r.get(0))
            .unwrap(),
    )
}

fn db() -> Connection {
    let mut db = Connection::open_in_memory().unwrap();
    initialize(&mut db, credentials()).unwrap();
    db
}

#[test]
fn writing_font_upgrade_preserves_existing_preferences() {
    let mut conn = db();
    conn.execute_batch(
        "DROP TABLE user_preferences;
         CREATE TABLE user_preferences (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            writing_font TEXT NOT NULL CHECK (writing_font IN ('wenkai', 'courier', 'system'))
         );
         INSERT INTO user_preferences SELECT id, 'wenkai' FROM users WHERE role='admin';",
    )
    .unwrap();
    initialize(&mut conn, None).unwrap();
    let saved = || {
        conn.query_row("SELECT writing_font FROM user_preferences", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap()
    };
    assert_eq!(saved(), "wenkai");
    conn.execute("UPDATE user_preferences SET writing_font='zhenkai'", [])
        .unwrap();
    initialize(&mut conn, None).unwrap();
    assert_eq!(
        conn.query_row("SELECT writing_font FROM user_preferences", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "zhenkai"
    );
}

fn add(db: &Workspace<'_>, parent: Option<&str>, content: &str) -> String {
    create(
        db,
        Create {
            position: Position {
                parent_id: parent.map(String::from),
                before_id: None,
            },
            text: Text {
                content: content.into(),
                ..Default::default()
            },
        },
    )
    .unwrap()
    .focus
    .unwrap()
}

#[test]
fn nested_search_requires_a_visible_ancestor() {
    let conn = db();
    let personal = scope(&conn);
    let project = add(&personal, None, "#项目 @小林");
    let section = add(&personal, Some(&project), "会议");
    let open = add(&personal, Some(&section), "跟进 @小林");
    let done = add(&personal, Some(&section), "已处理 @小林");
    patch(
        &personal,
        &done,
        Patch {
            is_completed: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    add(&personal, None, "项目外 @小林");
    let query = "#项目 > @小林 -is:completed";
    assert_eq!(
        search_nodes(&personal, query)
            .unwrap()
            .into_iter()
            .map(|n| n.id)
            .collect::<Vec<_>>(),
        vec![open]
    );
    let share = Workspace {
        db: &conn,
        owner: personal.owner.clone(),
        root: Some(section),
    };
    assert!(search_nodes(&share, query).unwrap().is_empty());
    assert_eq!(
        search_nodes(&share, "会议 > @小林 -is:completed")
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn owner_and_trigram_lifecycle() {
    let mut db = db();
    initialize(&mut db, None).unwrap();
    let db = scope(&db);
    let root = add(&db, None, "本地中文搜索引擎 #项目 @王");
    let child = add(&db, Some(&root), "其他 #项目组 @王五");
    assert_eq!(search_nodes(&db, "#项目").unwrap().len(), 1);
    assert_eq!(search_nodes(&db, "@王").unwrap().len(), 1);
    assert_eq!(search_nodes(&db, "中文").unwrap().len(), 1);
    assert_eq!(
        search_nodes(&db, "中文搜索 #项目 @王 -is:completed")
            .unwrap()
            .len(),
        1
    );
    assert!(search_nodes(&db, "\"中文 引擎\"").unwrap().is_empty());
    patch(
        &db,
        &root,
        Patch {
            content: Some("完成 100%_".into()),
            note: Some("甲\"乙 内网 计划".into()),
            is_completed: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    for q in ["甲\"乙", "\"内网 计划\" is:completed", "%_", "_", "%"] {
        assert_eq!(search_nodes(&db, q).unwrap().len(), 1, "{q}");
    }
    for q in ["a\"*", "\" OR \"", "中文搜索", "-is:completed 计划"] {
        assert!(search_nodes(&db, q).unwrap().is_empty(), "{q}");
    }
    assert_eq!(delete(&db, &root).unwrap().removed.len(), 2);
    assert!(get(&db, &child).is_err());
    assert!(search_nodes(&db, "甲\"乙").unwrap().is_empty());
    assert!(search_nodes(&db, "其他").unwrap().is_empty());
}

#[test]
fn dense_insertion_rebalances_only_this_parent() {
    let mut db = db();
    let transaction = db.transaction().unwrap();
    let tx = scope(&transaction);
    let root = add(&tx, None, "parent");
    let sibling = add(&tx, None, "other");
    let mut ids = vec![add(&tx, Some(&root), "anchor")];
    let mut rebalanced = false;
    for _ in 0..420 {
        let changes = create(
            &tx,
            Create {
                position: Position {
                    parent_id: Some(root.clone()),
                    before_id: ids.first().cloned(),
                },
                ..Default::default()
            },
        )
        .unwrap();
        ids.insert(0, changes.focus.unwrap());
        rebalanced |= changes.nodes.len() > 1;
    }
    assert!(rebalanced);
    transaction.commit().unwrap();
    let db = scope(&db);
    let children: Vec<_> = tree(&db, Some(&root))
        .unwrap()
        .into_iter()
        .filter(|n| n.parent_id.is_some())
        .collect();
    assert!(children.iter().all(|n| n.sort_key.len() <= 64));
    assert!(children.windows(2).all(|w| w[0].sort_key < w[1].sort_key));
    assert_eq!(children.into_iter().map(|n| n.id).collect::<Vec<_>>(), ids);
    assert_eq!(get(&db, &sibling).unwrap().version, 1);
}

#[test]
fn batch_reorder_indent_and_cycles() {
    let conn = db();
    let db = scope(&conn);
    let a = add(&db, None, "a");
    let b = add(&db, None, "b");
    let c = add(&db, None, "c");
    let ids = vec![b.clone(), c.clone()];
    indent(
        &db,
        Indent {
            ids: ids.clone(),
            outdent: false,
        },
    )
    .unwrap();
    assert_eq!(tree(&db, Some(&a)).unwrap().len(), 3);
    assert!(
        move_nodes(
            &db,
            Move {
                ids: vec![a.clone()],
                position: Position {
                    parent_id: Some(b.clone()),
                    before_id: None
                }
            }
        )
        .is_err()
    );
    indent(
        &db,
        Indent {
            ids: ids.clone(),
            outdent: true,
        },
    )
    .unwrap();
    move_nodes(
        &db,
        Move {
            ids,
            position: Position {
                parent_id: None,
                before_id: Some(a.clone()),
            },
        },
    )
    .unwrap();
    assert_eq!(
        tree(&db, None)
            .unwrap()
            .into_iter()
            .map(|n| n.id)
            .collect::<Vec<_>>(),
        vec![b, c, a]
    );
}

#[test]
fn split_and_merge_preserve_children_and_notes() {
    let conn = db();
    let db = scope(&conn);
    let a = add(&db, None, "甲乙");
    let b = split(
        &db,
        &a,
        Split {
            day: None,
            expected: None,
            left: "甲".into(),
            right: "乙".into(),
        },
    )
    .unwrap()
    .focus
    .unwrap();
    patch(
        &db,
        &b,
        Patch {
            note: Some("备注".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let c = add(&db, Some(&b), "child");
    merge(
        &db,
        &b,
        Merge {
            previous_id: a.clone(),
        },
    )
    .unwrap();
    let first = get(&db, &a).unwrap();
    assert_eq!(first.content, "甲乙");
    assert_eq!(first.note, "备注");
    assert_eq!(get(&db, &c).unwrap().parent_id, Some(a));
    assert!(get(&db, &b).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_writes_read_only_pool_and_rollback() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("flowcore.db"), credentials()).unwrap();
    store
        .read(|c| {
            assert_eq!(
                c.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))?,
                "wal"
            );
            assert!(c.execute("DELETE FROM users", []).is_err());
            Ok(())
        })
        .await
        .unwrap();
    let err = store
        .write(|c| -> Result<()> {
            add(&scope(c), None, "rollback");
            Err(Error::Invalid("abort"))
        })
        .await;
    assert!(err.is_err());
    let mut tasks = tokio::task::JoinSet::new();
    for i in 0..500 {
        let store = store.clone();
        tasks.spawn(async move {
            store
                .write(move |c| {
                    create(
                        &scope(c),
                        Create {
                            text: Text {
                                content: format!("并发任务{i}"),
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                    )
                })
                .await
                .unwrap();
            if i % 25 == 0 {
                store.read(|c| tree(&scope(c), None)).await.unwrap();
            }
        });
    }
    while let Some(result) = tasks.join_next().await {
        result.unwrap();
    }
    let nodes = store.read(|c| tree(&scope(c), None)).await.unwrap();
    assert_eq!(nodes.len(), 500);
    assert!(nodes.windows(2).all(|w| w[0].sort_key < w[1].sort_key));
}

#[test]
fn trial_bootstrap_preserves_disabled_state_and_existing_test_accounts() {
    use super::access::trial_id;

    let mut conn = db();
    let id = trial_id(&conn).unwrap().unwrap();
    initialize(&mut conn, None).unwrap();
    assert_eq!(trial_id(&conn).unwrap().as_ref(), Some(&id));
    conn.execute("UPDATE users SET is_active=0 WHERE id=?1", [&id])
        .unwrap();
    initialize(&mut conn, None).unwrap();
    assert!(trial_id(&conn).unwrap().is_none());

    // Simulate an older database with a real user named test.
    conn.execute(
        "UPDATE users SET is_active=1, password_hash='existing' WHERE id=?1",
        [&id],
    )
    .unwrap();
    initialize(&mut conn, None).unwrap();
    assert!(trial_id(&conn).unwrap().is_none());
    let hash: String = conn
        .query_row("SELECT password_hash FROM users WHERE id=?1", [&id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(hash, "existing");

    let mut fresh = Connection::open_in_memory().unwrap();
    let mut admin = credentials().unwrap();
    admin.username = "test".into();
    initialize(&mut fresh, Some(admin)).unwrap();
    assert!(trial_id(&fresh).unwrap().is_none());
    let username: String = fresh
        .query_row("SELECT username FROM users WHERE role='admin'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(username, "test");
}

#[test]
fn bootstrap_migrates_local_once_without_reassigning_nodes() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(include_str!("schema.sql")).unwrap();
    conn.execute_batch(
        "INSERT INTO users(id,username,display_name,password_hash,created_at,updated_at)
      VALUES ('local','local','本地用户','!',0,0);",
    )
    .unwrap();
    let root = add(
        &Workspace::personal(&conn, "local".into()),
        None,
        "已验收的笔记",
    );
    assert!(initialize(&mut conn, None).is_err());
    initialize(&mut conn, credentials()).unwrap();
    let hash: String = conn
        .query_row(
            "SELECT password_hash FROM users WHERE id='local'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(hash.starts_with("$argon2id$"));
    initialize(
        &mut conn,
        Some(auth::Credentials {
            username: "different".into(),
            password: "new pass".into(),
        }),
    )
    .unwrap();
    let db = scope(&conn);
    assert_eq!(get(&db, &root).unwrap().content, "已验收的笔记");
    assert_eq!(db.owner, "local");
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM users WHERE username='owner' AND password_hash=?1",
            [hash],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
fn shared_subtree_never_exposes_ancestors_or_siblings() {
    let conn = db();
    let own = scope(&conn);
    let outside = add(&own, None, "保密项目");
    let root = add(&own, Some(&outside), "分享项目");
    let child = add(&own, Some(&root), "子项");
    let leaf = add(&own, Some(&child), "孙项");
    let shared = Workspace {
        db: &conn,
        owner: own.owner.clone(),
        root: Some(root.clone()),
    };
    assert!(get(&shared, &root).unwrap().parent_id.is_none());
    assert_eq!(tree(&shared, None).unwrap().len(), 3);
    assert_eq!(search_nodes(&shared, "项目").unwrap().len(), 1);
    assert!(search_nodes(&shared, "保密项目").unwrap().is_empty());
    assert!(matches!(get(&shared, &outside), Err(Error::Forbidden)));
    assert!(matches!(
        tree(&shared, Some(&outside)),
        Err(Error::Forbidden)
    ));
    assert!(patch(&shared, &outside, Patch::default()).is_err());
    assert!(create(&shared, Create::default()).is_err());
    assert!(delete(&shared, &root).is_err());
    assert!(
        split(
            &shared,
            &root,
            Split {
                day: None,
                expected: None,
                left: "".into(),
                right: "".into()
            }
        )
        .is_err()
    );
    assert!(
        merge(
            &shared,
            &child,
            Merge {
                previous_id: outside.clone()
            }
        )
        .is_err()
    );
    assert!(
        indent(
            &shared,
            Indent {
                ids: vec![child.clone()],
                outdent: true
            }
        )
        .is_err()
    );
    for (id, parent, before) in [
        (&outside, Some(&root), None),
        (&child, Some(&outside), None),
        (&child, None, None),
        (&child, Some(&root), Some(&outside)),
        (&root, Some(&outside), None),
    ] {
        assert!(
            move_nodes(
                &shared,
                Move {
                    ids: vec![id.clone()],
                    position: Position {
                        parent_id: parent.cloned(),
                        before_id: before.cloned()
                    }
                }
            )
            .is_err()
        );
    }
    conn.execute("UPDATE nodes SET deleted_at=1 WHERE id=?1", [&child])
        .unwrap();
    assert!(matches!(get(&shared, &leaf), Err(Error::Forbidden)));
    assert!(tree(&shared, Some(&leaf)).is_err());
    assert_eq!(tree(&shared, None).unwrap().len(), 1);
}

#[test]
fn share_grants_expire_and_are_bound_to_one_share() {
    use super::access::Access;
    let conn = db();
    let own = scope(&conn);
    let root = add(&own, None, "分享项目");
    for id in ["a", "b"] {
        conn.execute("INSERT INTO shares(id,token,root_node_id,created_by,permission,password_hash,created_at)
            VALUES(?1,?1,?2,?3,'read','required',unixepoch())",rusqlite::params![id,root,own.owner]).unwrap();
    }
    conn.execute_batch("INSERT INTO share_grants VALUES('grant','a',unixepoch()+60);")
        .unwrap();
    let mut access = Access {
        token: Some("b".into()),
        grant: "grant".into(),
        ..Default::default()
    };
    assert!(matches!(access.scope(&conn, false), Err(Error::Locked)));
    access.token = Some("a".into());
    assert!(access.scope(&conn, false).is_ok());
    assert!(matches!(access.scope(&conn, true), Err(Error::Forbidden)));
    conn.execute_batch("UPDATE share_grants SET expires_at=unixepoch();")
        .unwrap();
    assert!(matches!(access.scope(&conn, false), Err(Error::Locked)));
    conn.execute_batch("UPDATE shares SET password_hash=NULL,require_login=1;")
        .unwrap();
    assert!(matches!(
        access.scope(&conn, false),
        Err(Error::Unauthorized)
    ));
    conn.execute_batch("UPDATE shares SET require_login=0, expires_at=unixepoch();")
        .unwrap();
    assert!(matches!(access.scope(&conn, false), Err(Error::Gone)));
    conn.execute_batch("UPDATE shares SET expires_at=NULL,is_revoked=1;")
        .unwrap();
    assert!(matches!(access.scope(&conn, false), Err(Error::Gone)));
}

#[test]
fn share_depth_guard_stops_even_on_broken_parent_chain() {
    let conn = db();
    let own = scope(&conn);
    let root = add(&own, None, "root");
    let mut latest = root.clone();
    let shared = Workspace {
        db: &conn,
        owner: own.owner.clone(),
        root: Some(root.clone()),
    };
    for _ in 0..256 {
        latest = add(&own, Some(&latest), "nested");
    }
    assert_eq!(shared.check(&latest).unwrap(), 256);
    let too_deep = add(&own, Some(&latest), "too deep");
    assert!(matches!(shared.check(&too_deep), Err(Error::Forbidden)));
    assert!(delete(&shared, &latest).is_err());
    conn.execute("UPDATE nodes SET parent_id=id WHERE id=?1", [&latest])
        .unwrap();
    assert!(matches!(shared.check(&latest), Err(Error::Forbidden)));
}

#[test]
fn simultaneous_yrs_edits_preserve_plain_text_search_and_retries() {
    use super::documents::merge_update;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use yrs::{Doc, ReadTxn, StateVector, Text, Transact, Update, updates::decoder::Decode};
    let conn = db();
    let own = scope(&conn);
    let id = add(&own, None, "中文😀");
    let seed = Doc::with_client_id(1);
    let content = seed.get_or_insert_text("content");
    content.insert(&mut seed.transact_mut(), 0, "中文😀");
    let initial = seed
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    let change = |client, index, text: &str| {
        let copy = Doc::with_client_id(client);
        copy.transact_mut()
            .apply_update(Update::decode_v1(&initial).unwrap())
            .unwrap();
        let before = copy.transact().state_vector();
        copy.get_or_insert_text("content")
            .insert(&mut copy.transact_mut(), index, text);
        STANDARD.encode(copy.transact().encode_state_as_update_v1(&before))
    };
    let left = change(11, 0, "共编");
    let right = change(12, "中文😀".len() as u32, "测试");
    merge_update(&own, &id, &left).unwrap();
    let combined = merge_update(&own, &id, &right).unwrap();
    assert_eq!(combined.content, "共编中文😀测试");
    let reverse = add(&own, None, "中文😀");
    merge_update(&own, &reverse, &right).unwrap();
    assert_eq!(
        merge_update(&own, &reverse, &left).unwrap().content,
        combined.content
    );
    let make = |client, field, text: &str| {
        let doc = Doc::with_client_id(client);
        let body = doc.get_or_insert_text(field);
        body.insert(&mut doc.transact_mut(), 0, text);
        STANDARD.encode(
            doc.transact()
                .encode_state_as_update_v1(&StateVector::default()),
        )
    };
    // Insertions into independent fields on an empty document also need to
    // survive deliveries in either order.
    let id2 = add(&own, None, "");
    let a = make(10, "content", "同步正文");
    let b = make(20, "note", "协同备注");
    merge_update(&own, &id2, &b).unwrap();
    let merged = merge_update(&own, &id2, &a).unwrap();
    assert_eq!(merged.content, "同步正文");
    assert_eq!(merged.note, "协同备注");
    assert_eq!(
        merged.version,
        merge_update(&own, &id2, &b).unwrap().version
    );
    assert_eq!(search_nodes(&own, "协同备注").unwrap()[0].id, id2);
    assert!(merge_update(&own, &id, "!invalid").is_err());
    assert!(merge_update(&own, &id, &make(30, "other", "不支持")).is_err());
    let node = patch(
        &own,
        &id,
        Patch {
            content: Some("中间😀".into()),
            layout: Some("board".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(node.layout, "board");
    assert!(
        patch(
            &own,
            &id,
            Patch {
                layout: Some("unknown".into()),
                ..Default::default()
            }
        )
        .is_err()
    );
    assert_eq!(merge_update(&own, &id, &b).unwrap().content, "中间😀");
}

#[test]
fn mirrors_respect_share_boundaries_and_prevent_transitive_cycles() {
    use super::mirrors;
    let conn = db();
    let own = scope(&conn);
    let root = add(&own, None, "root");
    let a = add(&own, Some(&root), "a");
    let b = add(&own, Some(&root), "b");
    let c = add(&own, Some(&root), "c");
    let child = add(&own, Some(&c), "child");
    let private = add(&own, None, "private");
    let shared = Workspace {
        owner: own.owner.clone(),
        db: &conn,
        root: Some(root.clone()),
    };
    let link = |parent: &str, target: &str| NewMirror {
        target_node_id: target.to_owned(),
        position: Position {
            parent_id: Some(parent.to_owned()),
            before_id: None,
        },
    };
    let hidden = mirrors::put(&own, None, link(&a, &private)).unwrap();
    assert!(mirrors::list(&shared).unwrap().is_empty());
    assert!(mirrors::remove(&shared, &hidden.id).is_err());
    assert!(mirrors::put(&shared, None, link(&private, &b)).is_err());
    assert!(mirrors::put(&shared, None, link(&b, &private)).is_err());
    assert!(mirrors::put(&own, None, link(&child, &root)).is_err());
    let first = mirrors::put(&shared, None, link(&a, &b)).unwrap();
    mirrors::put(&shared, None, link(&b, &c)).unwrap();
    assert!(mirrors::put(&shared, None, link(&child, &a)).is_err());
    assert!(mirrors::put(&shared, Some(&first.id), link(&child, &b)).is_err());
    assert!(
        move_nodes(
            &shared,
            Move {
                ids: vec![a.clone()],
                position: Position {
                    parent_id: Some(child),
                    before_id: None
                }
            }
        )
        .is_err()
    );
    assert_eq!(mirrors::list(&shared).unwrap().len(), 2);
    mirrors::remove(&shared, &first.id).unwrap();
    assert_eq!(get(&own, &b).unwrap().parent_id, Some(root));
}

#[test]
fn trash_preserves_distinct_deletions_and_rejects_stale_restore() {
    let conn = db();
    let own = scope(&conn);
    let parent = add(&own, None, "项目");
    let a = add(&own, Some(&parent), "先删除的节点");
    let b = add(&own, Some(&parent), "中文搜索");
    let grandchild = add(&own, Some(&b), "进度");
    let before = patch(
        &own,
        &b,
        Patch {
            note: Some("协同备注".into()),
            layout: Some("board".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let original = delete(&own, &a).unwrap().trash_id.unwrap();
    let batch = delete(&own, &parent).unwrap().trash_id.unwrap();
    let entries = trash::list(&own).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().any(|e| e.id == batch && e.count == 3));
    assert!(entries.iter().any(|e| e.id == original && e.missing_parent));
    assert!(search_nodes(&own, "中文搜索").unwrap().is_empty());
    trash::restore(&own, &batch, false).unwrap();
    assert!(get(&own, &a).is_err());
    assert_eq!(
        get(&own, &grandchild).unwrap().parent_id.as_deref(),
        Some(b.as_str())
    );
    let restored = get(&own, &b).unwrap();
    assert_eq!(restored.y_state, before.y_state);
    assert_eq!(restored.layout, "board");
    assert_eq!(search_nodes(&own, "协同备注").unwrap().len(), 1);
    assert_eq!(search_nodes(&own, "中文").unwrap().len(), 1);
    assert_eq!(
        trash::restore(&own, &original, false).unwrap().parent_id,
        Some(parent)
    );
    let newer = delete(&own, &a).unwrap().trash_id.unwrap();
    assert!(matches!(
        trash::restore(&own, &original, false),
        Err(Error::Missing)
    ));
    assert!(
        trash::restore(&own, &newer, true)
            .unwrap()
            .parent_id
            .is_none()
    );
    assert!(trash::list(&own).unwrap().is_empty());
}

#[test]
fn trash_scope_and_sibling_collisions() {
    use super::mirrors;
    let conn = db();
    let own = scope(&conn);
    let root = add(&own, None, "分享");
    let child = add(&own, Some(&root), "子节点");
    let other = add(&own, None, "其他");
    let m = mirrors::put(
        &own,
        None,
        NewMirror {
            position: Position {
                parent_id: Some(other.clone()),
                before_id: None,
            },
            target_node_id: child.clone(),
        },
    )
    .unwrap();
    let shared = Workspace {
        db: &conn,
        root: Some(root.clone()),
        owner: own.owner.clone(),
    };
    assert!(delete(&shared, &child).unwrap().trash_id.is_none());
    let batch = trash::list(&own).unwrap().pop().unwrap().id;
    assert!(matches!(trash::list(&shared), Err(Error::Forbidden)));
    assert!(matches!(
        trash::restore(&shared, &batch, false),
        Err(Error::Forbidden)
    ));
    let stranger = Workspace::personal(&conn, "unrelated".to_string());
    assert!(trash::list(&stranger).unwrap().is_empty());
    assert!(matches!(
        trash::restore(&stranger, &batch, false),
        Err(Error::Missing)
    ));
    let replacement = add(&own, Some(&root), "占位");
    let duplicate = add(&own, Some(&other), "相同位置");
    let recovered = trash::restore(&own, &batch, false).unwrap();
    assert_ne!(
        recovered.sort_key,
        get(&own, &replacement).unwrap().sort_key
    );
    assert_ne!(
        mirrors::get(&own, &m.id).unwrap().sort_key,
        get(&own, &duplicate).unwrap().sort_key
    );
    assert_eq!(recovered.parent_id, Some(root));
}

#[test]
fn restoration_rejects_a_new_mirror_cycle_atomically() {
    use super::mirrors;
    let mut conn = db();
    let own = scope(&conn);
    let a = add(&own, None, "项目");
    let b = add(&own, Some(&a), "子项");
    let c = add(&own, None, "另一项目");
    mirrors::put(
        &own,
        None,
        NewMirror {
            target_node_id: c.clone(),
            position: Position {
                parent_id: Some(b.clone()),
                before_id: None,
            },
        },
    )
    .unwrap();
    let batch = delete(&own, &b).unwrap().trash_id.unwrap();
    move_nodes(
        &own,
        Move {
            ids: vec![a],
            position: Position {
                parent_id: Some(c),
                before_id: None,
            },
        },
    )
    .unwrap();
    let tx = conn.transaction().unwrap();
    assert!(matches!(
        trash::restore(&scope(&tx), &batch, false),
        Err(Error::Invalid(_))
    ));
    tx.rollback().unwrap();
    let own = scope(&conn);
    assert!(get(&own, &b).is_err());
    assert_eq!(trash::list(&own).unwrap().len(), 1);
    assert!(
        trash::restore(&own, &batch, true)
            .unwrap()
            .parent_id
            .is_none()
    );
}

#[test]
fn legacy_deletions_migrate_once_and_new_merges_stay_out_of_trash() {
    let mut conn = db();
    let own = scope(&conn);
    let parent = add(&own, None, "旧项目");
    let child = add(&own, Some(&parent), "第一组");
    let separate = add(&own, Some(&parent), "第二组");
    conn.execute_batch("DROP TABLE trash_members;UPDATE nodes SET deleted_at=20;")
        .unwrap();
    conn.execute("UPDATE nodes SET deleted_at=10 WHERE id=?1", [&separate])
        .unwrap();
    initialize(&mut conn, None).unwrap();
    let own = scope(&conn);
    let entries = trash::list(&own).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|e| e.legacy));
    assert!(
        trash::restore(&own, &separate, false)
            .unwrap()
            .parent_id
            .is_none()
    );
    trash::restore(&own, &parent, false).unwrap();
    assert_eq!(
        get(&own, &child).unwrap().parent_id.as_deref(),
        Some(parent.as_str())
    );
    merge(
        &own,
        &separate,
        Merge {
            previous_id: parent,
        },
    )
    .unwrap();
    initialize(&mut conn, None).unwrap();
    assert!(trash::list(&scope(&conn)).unwrap().is_empty());
}

#[test]
fn detached_subtree_rebinds_internal_mirrors_and_excludes_private_targets() {
    use super::mirrors;
    let conn = db();
    let own = scope(&conn);
    let root = add(&own, None, "shared");
    let source = add(&own, Some(&root), "中文镜像测试");
    let a = add(&own, Some(&source), "a");
    let b = add(&own, Some(&source), "b");
    let dest = add(&own, Some(&root), "destination");
    let private = add(&own, None, "private");
    let link = |p: &str, t: &str| {
        mirrors::put(
            &own,
            None,
            NewMirror {
                target_node_id: t.into(),
                position: Position {
                    parent_id: Some(p.into()),
                    before_id: None,
                },
            },
        )
        .unwrap()
    };
    let old = link(&dest, &source);
    link(&a, &b);
    link(&a, &private);
    let shared = Workspace {
        owner: own.owner.clone(),
        root: Some(root),
        db: &conn,
    };
    let new = mirrors::duplicate(&shared, &source, Some(&old), |_, _| Ok(())).unwrap();
    assert_eq!(new.parent_id.as_deref(), Some(dest.as_str()));
    assert_eq!(new.sort_key, old.sort_key);
    assert!(mirrors::get(&own, &old.id).is_err());
    let branch = tree(&own, Some(&new.id)).unwrap();
    assert_eq!(branch.len(), 3);
    let find = |s: &str| &branch.iter().find(|n| n.content == s).unwrap().id;
    let refs = mirrors::list(&own).unwrap();
    assert_eq!(refs.len(), 3);
    assert!(
        refs.iter()
            .any(|m| m.parent_id.as_ref() == Some(find("a")) && &m.target_node_id == find("b"))
    );
    assert_eq!(search_nodes(&own, "镜像测试").unwrap().len(), 2);
    assert!(mirrors::duplicate(&shared, &private, None, |_, _| Ok(())).is_err());
}

#[test]
fn dates_repeat_and_validate_in_single_node() {
    let conn = db();
    let own = scope(&conn);
    let id = add(&own, None, "检查进度");
    let task = |date: &str, repeat: &str| Patch {
        meta: Some(Meta {
            kind: "todo".into(),
            date: date.into(),
            repeat: repeat.into(),
            ..Default::default()
        }),
        ..Default::default()
    };
    assert!(patch(&own, &id, task("2025-02-30", "daily")).is_err());
    for (start, rule, next) in [
        ("2024-01-31", "monthly", "2024-02-29"),
        ("2024-02-29", "yearly", "2025-02-28"),
        ("2026-12-25", "weekday", "2026-12-28"),
        ("2026-12-31", "daily", "2027-01-01"),
    ] {
        patch(&own, &id, task(start, rule)).unwrap();
        let result = patch(
            &own,
            &id,
            Patch {
                is_completed: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(result.meta.date, next);
        assert!(!result.is_completed);
    }
}
#[test]
fn styled_ranges_follow_edits_and_reject_invalid_offsets() {
    let conn = db();
    let own = scope(&conn);
    let id = add(&own, None, "中😀文");
    let style = |to| Patch {
        meta: Some(Meta {
            marks: vec![Mark {
                from: 1,
                to,
                style: "bold".into(),
                href: None,
                value: None,
            }],
            ..Default::default()
        }),
        ..Default::default()
    };
    assert!(patch(&own, &id, style(2)).is_err());
    patch(&own, &id, style(3)).unwrap();
    let result = patch(
        &own,
        &id,
        Patch {
            content: Some("新中😀文".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(result.meta.marks[0].from, 2);
    assert_eq!(result.meta.marks[0].to, 4);
}

#[test]
fn combined_search_filters_whole_tags_properties_ranges_and_literal_quotes() {
    let mut c = db();
    initialize(&mut c, None).unwrap();
    let db = scope(&c);
    let id = add(&db, None, "团队 周会 #项目组 @王五");
    add(&db, None, "团队会议 #项目 @王");
    patch(
        &db,
        &id,
        Patch {
            note: Some("100%_ is:completed".into()),
            meta: Some(crate::domain::Meta {
                kind: "todo".into(),
                date: "2026-12-23".into(),
                repeat: "weekly".into(),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .unwrap();
    for q in [
        "团队 -#项目 -@王",
        "-团队会议 -is:completed",
        "团队 -会议",
        "is:todo has:repeat has:date has:note -has:file",
        "\"is:completed\" -is:template",
        "date:2026-12-23",
        "date:2026-12-21..2026-12-23",
        "date:..2026-12-23",
        "date:2026-12-23..",
    ] {
        let rows = search_nodes(&db, q).unwrap();
        assert_eq!(rows.len(), 1, "{q}");
        assert_eq!(rows[0].id, id, "{q}");
    }
    for q in [
        "has:date -\"团队 周会\"",
        "date:2026-12-24..",
        "has:note -%_",
        "has:repeat -date:2026-12-23",
    ] {
        assert!(search_nodes(&db, q).unwrap().is_empty(), "{q}");
    }
}

#[test]
fn capture_is_private_and_preserves_filing_state_on_undo() {
    use super::actions::{Action, apply};
    use serde_json::json;
    let c = db();
    let own = scope(&c);
    let capture = || {
        serde_json::from_value(json!({"capture":true,"rows":[
            {"depth":0,"content":"快速记录"},
            {"depth":1,"content":"行动项","meta":{"kind":"todo"}},
            {"depth":0,"content":"另一条记录"}
        ]}))
        .unwrap()
    };
    let created = import(&own, capture()).unwrap();
    let id = created.nodes[0].id.clone();
    assert_eq!(created.nodes[1].meta.kind, "todo");
    assert_eq!(search_nodes(&own, "is:inbox").unwrap().len(), 2);
    let share = Workspace {
        db: &c,
        owner: own.owner.clone(),
        root: Some(id.clone()),
    };
    assert!(matches!(import(&share, capture()), Err(Error::Forbidden)));
    assert!(!get(&share, &id).unwrap().inbox);
    assert!(search_nodes(&share, "is:inbox").unwrap().is_empty());
    let file = || {
        vec![Action::Inbox {
            id: id.clone(),
            active: false,
        }]
    };
    assert!(matches!(
        apply(&share, file(), |_, _| Ok(())),
        Err(Error::Forbidden)
    ));
    let undo = apply(&own, file(), |_, _| Ok(())).unwrap();
    assert!(!get(&own, &id).unwrap().inbox);
    apply(&own, undo, |_, _| Ok(())).unwrap();
    assert!(get(&own, &id).unwrap().inbox);
}

#[test]
fn paste_reuses_only_empty_leaf_and_keeps_following_siblings() {
    use serde_json::json;
    let c = db();
    let own = scope(&c);
    let id = add(&own, None, "");
    let tail = add(&own, None, "末尾");
    let paste = || {
        serde_json::from_value(json!({"after_id":id,"reuse_empty":true,"rows":[
            {"depth":0,"content":"开始"},
            {"depth":1,"content":"下级"},
            {"depth":0,"content":"第二项"}
        ]}))
        .unwrap()
    };
    let one = import(&own, paste()).unwrap();
    assert_eq!(one.nodes[0].id, id);
    assert_eq!(one.nodes[1].parent_id.as_ref(), Some(&id));
    assert!(one.nodes[2].sort_key < get(&own, &tail).unwrap().sort_key);
    patch(
        &own,
        &id,
        Patch {
            content: Some("其他人在编辑".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let two = import(&own, paste()).unwrap();
    assert_ne!(two.nodes[0].id, id);
    assert_eq!(get(&own, &id).unwrap().content, "其他人在编辑");
    assert!(two.nodes[2].sort_key < one.nodes[2].sort_key);
}

#[test]
fn calendar_split_keeps_siblings_on_the_day_without_copying_recurrence() {
    let conn = db();
    let db = scope(&conn);
    let id = add(&db, None, "甲乙");
    let date = "2028-02-29";
    patch(
        &db,
        &id,
        Patch {
            meta: Some(Meta {
                kind: "todo".into(),
                date: date.into(),
                repeat: "weekly".into(),
                ..Default::default()
            }),
            ..Default::default()
        },
    )
    .unwrap();
    let before = split(
        &db,
        &id,
        Split {
            day: Some(date.into()),
            expected: Some("甲乙".into()),
            left: String::new(),
            right: "甲乙".into(),
        },
    )
    .unwrap()
    .focus
    .unwrap();
    let sibling = get(&db, &before).unwrap();
    let original = get(&db, &id).unwrap();
    assert!(sibling.sort_key < original.sort_key);
    assert!(sibling.content.is_empty());
    assert_eq!(sibling.meta.date, date);
    assert!(sibling.meta.repeat.is_empty());
    assert_eq!(original.content, "甲乙");
    assert_eq!(original.meta.repeat, "weekly");
    let input = |day: &str| Split {
        day: Some(day.into()),
        expected: Some("甲乙".into()),
        left: "甲".into(),
        right: "乙".into(),
    };
    assert!(split(&db, &id, input("2028-02-28")).is_err());
    let next = split(&db, &id, input(date)).unwrap().focus.unwrap();
    let sibling = get(&db, &next).unwrap();
    assert_eq!(sibling.meta.date, date);
    assert!(sibling.meta.repeat.is_empty());
    assert_eq!(get(&db, &id).unwrap().meta.repeat, "weekly");
}

#[tokio::test]
async fn calendar_creates_one_ordinary_path_per_owner_even_with_concurrent_visits() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(&dir.path().join("flowcore.db"), credentials()).unwrap();
    let mut jobs = tokio::task::JoinSet::new();
    for _ in 0..12 {
        let store = store.clone();
        jobs.spawn(async move {
            store
                .write(|c| super::calendar::open(&scope(c), "2028-02-29"))
                .await
                .unwrap()
                .focus
                .unwrap()
        });
    }
    let id = jobs.join_next().await.unwrap().unwrap();
    while let Some(next) = jobs.join_next().await {
        assert_eq!(next.unwrap(), id);
    }
    store
        .write(move |c| {
            let db = scope(c);
            assert_eq!(tree(&db, None)?.len(), 4);
            let note = get(&db, &id)?;
            assert_eq!(note.content, "Tue, Feb 29");
            assert_eq!(note.meta, Meta::default());
            let other = Workspace::personal(c, super::access::trial_id(c)?.unwrap());
            assert_ne!(
                super::calendar::open(&other, "2028-02-29")?.focus.as_ref(),
                Some(&id)
            );
            let shared = Workspace {
                db: c,
                owner: db.owner.clone(),
                root: Some(id.clone()),
            };
            assert!(matches!(
                super::calendar::open(&shared, "2028-02-29"),
                Err(Error::Forbidden)
            ));
            assert!(get(&shared, &id)?.calendar_key.is_none());
            Ok(())
        })
        .await
        .unwrap();
}

#[test]
fn calendar_uses_ids_not_titles_orders_dates_and_respects_deletion() {
    let conn = db();
    let db = scope(&conn);
    let open = |day| super::calendar::open(&db, day);
    let unrelated = add(&db, None, "Calendar");
    for invalid in [
        "2027-02-29",
        "0000-01-01",
        "2027-01-00",
        "2026-04-31",
        "2028-12-32",
        "今天",
    ] {
        assert!(open(invalid).is_err());
    }
    assert_eq!(tree(&db, None).unwrap().len(), 1);
    let path = open("2028-03-20").unwrap();
    assert_ne!(path.nodes[0].id, unrelated);
    let id = path.focus.unwrap();
    let child = add(&db, Some(&id), "保留的子项");
    patch(
        &db,
        &id,
        Patch {
            content: Some("自定义日记".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(open("2028-03-20").unwrap().focus.unwrap(), id);
    let earlier = open("2028-03-09").unwrap().focus.unwrap();
    assert!(get(&db, &earlier).unwrap().sort_key < get(&db, &id).unwrap().sort_key);
    assert_eq!(get(&db, &child).unwrap().parent_id.as_ref(), Some(&id));
    delete(&db, &id).unwrap();
    assert_ne!(open("2028-03-20").unwrap().focus.unwrap(), id);
    assert!(get(&db, &child).is_err());
    assert_eq!(get(&db, &unrelated).unwrap().calendar_key, None);
}

#[test]
fn hotkey_blocks_styles_and_links_are_validated() {
    let conn = db();
    let db = scope(&conn);
    let id = add(&db, None, "hello");
    for kind in ["heading", "heading2", "heading3", "number", "code", "ai"] {
        let meta = Meta {
            kind: kind.into(),
            marks: ["underline", "strike", "code"]
                .map(|style| Mark {
                    from: 0,
                    to: 4,
                    style: style.into(),
                    href: None,
                    value: None,
                })
                .to_vec(),
            ..Default::default()
        };
        super::tasks::save(&db, &id, &meta, "hello", "").unwrap();
        assert_eq!(get(&db, &id).unwrap().meta, meta);
    }
    let assign = |url: &str| {
        super::tasks::save(
            &db,
            &id,
            &Meta {
                marks: vec![Mark {
                    from: 0,
                    to: 3,
                    style: "link".into(),
                    href: Some(url.into()),
                    value: None,
                }],
                ..Default::default()
            },
            "hello",
            "",
        )
    };
    assert!(assign("javascript:alert(1)").is_err());
    assert!(assign("data:text/html,no").is_err());
    assert!(assign("https://example.org/path").is_ok());
    let rich = |style: &str, value: &str| {
        let mark = Mark {
            from: 0,
            to: 3,
            style: style.into(),
            href: None,
            value: Some(value.into()),
        };
        super::tasks::save(
            &db,
            &id,
            &Meta {
                marks: vec![mark.clone()],
                note_links: vec![mark],
                ..Default::default()
            },
            "hello",
            "styled note",
        )
    };
    assert!(rich("color", "#a1205e").is_ok());
    assert!(rich("background", "#fce96a80").is_ok());
    assert!(rich("font", "\"IBM Plex Mono\", monospace").is_ok());
    assert!(rich("color", "#fce96z").is_err());
    assert!(rich("font", "monospace;other").is_err());
}

#[test]
fn note_links_validate_and_remap_independently() {
    let conn = db();
    let db = scope(&conn);
    let id = add(&db, None, "title");
    let mut meta = Meta {
        note_links: vec![Mark {
            from: 2,
            to: 4,
            style: "link".into(),
            href: Some("javascript:bad".into()),
            value: None,
        }],
        ..Default::default()
    };
    assert!(super::tasks::save(&db, &id, &meta, "title", "😀示例").is_err());
    meta.note_links[0].href = Some("https://example.org/".into());
    assert!(super::tasks::save(&db, &id, &meta, "title", "短").is_err());
    patch(
        &db,
        &id,
        Patch {
            note: Some("😀示例".into()),
            meta: Some(meta),
            ..Default::default()
        },
    )
    .unwrap();
    let n = patch(
        &db,
        &id,
        Patch {
            content: Some("new title".into()),
            note: Some("前缀😀示例".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let m = &n.meta.note_links[0];
    assert_eq!((m.from, m.to), (4, 6));
    assert!(n.meta.marks.is_empty());
    let n = patch(
        &db,
        &id,
        Patch {
            note: Some(String::new()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(n.meta.note_links.is_empty());
}
