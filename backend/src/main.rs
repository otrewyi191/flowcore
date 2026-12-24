mod api;
mod assets;
mod domain;
mod store;

use std::{
    env,
    io::{Read, Write},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    path::PathBuf,
    time::Duration,
};

fn healthcheck(mut addr: SocketAddr) -> std::io::Result<()> {
    if addr.ip().is_unspecified() {
        addr.set_ip(if addr.is_ipv4() {
            std::net::Ipv4Addr::LOCALHOST.into()
        } else {
            std::net::Ipv6Addr::LOCALHOST.into()
        });
    }
    let timeout = Duration::from_secs(3);
    let mut stream = TcpStream::connect_timeout(&addr, timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    write!(
        stream,
        "GET /api/health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
    )?;
    let mut response = String::new();
    stream.take(4096).read_to_string(&mut response)?;
    if !response.starts_with("HTTP/1.1 200 ") || !response.ends_with("\r\n\r\nok") {
        return Err(std::io::Error::other("healthcheck failed"));
    }
    println!("ok");
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dir = PathBuf::from(env::var_os("FLOWCORE_DATA_DIR").unwrap_or_else(|| "./data".into()));
    if env::args().nth(1).as_deref() == Some("backup-db") {
        let destination = env::args_os()
            .nth(2)
            .ok_or("backup-db requires a destination")?;
        let source = rusqlite::Connection::open_with_flags(
            dir.join("flowcore.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)?;
        source.backup("main", &destination, None::<fn(_)>)?;
        rusqlite::Connection::open(&destination)?.execute_batch("PRAGMA journal_mode=DELETE;")?;
        return Ok(());
    }
    let bind = env::var("FLOWCORE_BIND").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let addr = bind
        .to_socket_addrs()?
        .next()
        .ok_or("invalid FLOWCORE_BIND")?;
    match env::args().nth(1).as_deref() {
        Some("healthcheck") => return Ok(healthcheck(addr)?),
        Some(_) => return Err("usage: flowcore [healthcheck | backup-db DESTINATION]".into()),
        None => {}
    }
    tracing_subscriber::fmt().with_ansi(false).init();
    std::fs::create_dir_all(&dir)?;
    let admin = env::var("FLOWCORE_ADMIN_USER")
        .ok()
        .zip(env::var("FLOWCORE_ADMIN_PASS").ok())
        .map(|(username, password)| domain::auth::Credentials { username, password });
    let db = store::Store::open(&dir.join("flowcore.db"), admin)?;
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!("FlowCore P3.6 listening on {}", listener.local_addr()?);
    axum::serve(listener, api::router(db))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
