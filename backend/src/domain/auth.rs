use super::{Error, Result};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;

pub const SESSION_SECONDS: i64 = 7 * 24 * 60 * 60;
pub const GRANT_SECONDS: i64 = 30 * 60;
// Not a password hash. Only the bootstrap code can assign this marker.
pub const TRIAL_MARKER: &str = "!trial";

#[derive(Serialize, Debug)]
pub struct User {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub role: String,
    pub is_active: bool,
    pub is_trial: bool,
}

#[derive(Deserialize)]
pub struct Credentials {
    pub username: String,
    pub password: String,
}

pub fn token() -> String {
    random_token::<32>()
}

pub fn share_token() -> String {
    random_token::<24>()
}

fn random_token<const BYTES: usize>() -> String {
    let mut bytes = [0; BYTES];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn digest(data: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for byte in Sha256::digest(data) {
        write!(out, "{byte:02x}").unwrap();
    }
    out
}

pub fn name(value: &str) -> Result<&str> {
    let s = value.trim();
    if s.is_empty() || s.chars().count() > 64 || s.chars().any(char::is_control) {
        return Err(Error::Invalid("名称需要 1 至 64 个有效字符"));
    }
    Ok(s)
}

pub fn password_hash(password: &str) -> Result<String> {
    if password.trim().chars().count() < 8 || password.len() > 512 {
        return Err(Error::Invalid("密码至少 8 个字符，最多 512 字节"));
    }
    Argon2::default()
        .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
        .map(|h| h.to_string())
        .map_err(|_| Error::Unavailable)
}

// Bound concurrent Argon2 memory usage. Never hold the writer during hashing.
async fn work<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    static SLOTS: Semaphore = Semaphore::const_new(3);
    let slot = SLOTS.acquire().await.map_err(|_| Error::Unavailable)?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        f()
    })
    .await
    .map_err(|_| Error::Unavailable)?
}
pub async fn hash(password: String) -> Result<String> {
    work(move || password_hash(&password)).await
}
pub async fn verify(password: String, encoded: String) -> Result<bool> {
    work(move || {
        let hash = PasswordHash::new(&encoded).map_err(|_| Error::Credentials)?;
        Ok(password.len() <= 512
            && Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok())
    })
    .await
}
