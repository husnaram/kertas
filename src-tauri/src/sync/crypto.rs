//! Client-side zero-knowledge encryption primitives (Argon2id + XChaCha20-Poly1305).

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const BLOB_MAGIC: &[u8; 4] = b"KRTS";
const BLOB_VERSION: u8 = 1;
const NONCE_LEN: usize = 24;
const HEADER_LEN: usize = 4 + 1 + NONCE_LEN;
const PAIRING_PREFIX: &str = "kertas-pair:v1:";

pub const AAD_MANIFEST: &[u8] = b"kertas-manifest-v1";
pub const AAD_PAIRING: &[u8] = b"kertas-pair-v1";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KdfParams {
    pub version: u8,
    pub salt_b64: String,
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl KdfParams {
    pub fn generate_default() -> Self {
        let mut salt = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut salt);
        Self {
            version: 1,
            salt_b64: B64.encode(salt),
            // 19 MiB / 2 passes: OWASP baseline safe for both Android & Desktop RAM.
            m_cost_kib: 19_456,
            t_cost: 2,
            p_cost: 1,
        }
    }

    pub fn decode_salt(&self) -> Result<Vec<u8>, String> {
        let salt = B64
            .decode(&self.salt_b64)
            .map_err(|e| format!("Invalid KDF salt base64: {e}"))?;
        if salt.len() < 8 {
            return Err("KDF salt too short".to_string());
        }
        Ok(salt)
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// Derives a 256-bit key using Argon2id and the stored KDF parameters.
pub fn derive_key(passphrase: &str, kdf: &KdfParams) -> Result<[u8; 32], String> {
    if passphrase.is_empty() {
        return Err("Encryption passphrase cannot be empty".to_string());
    }
    let salt = kdf.decode_salt()?;
    let params = Params::new(kdf.m_cost_kib, kdf.t_cost, kdf.p_cost, Some(32))
        .map_err(|e| format!("Invalid Argon2 parameters: {e}"))?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon
        .hash_password_into(passphrase.as_bytes(), &salt, &mut key)
        .map_err(|e| format!("Key derivation failed: {e}"))?;
    Ok(key)
}

/// Encrypts `plaintext` with XChaCha20-Poly1305 and domain-separated `aad`.
pub fn encrypt_bytes(key: &[u8; 32], plaintext: &[u8], aad: &[u8]) -> Result<Vec<u8>, String> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = XNonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| "AEAD encryption failed".to_string())?;

    let mut out = Vec::with_capacity(HEADER_LEN + ciphertext.len());
    out.extend_from_slice(BLOB_MAGIC);
    out.push(BLOB_VERSION);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

/// Decrypts an encrypted envelope produced by [`encrypt_bytes`].
pub fn decrypt_bytes(key: &[u8; 32], blob: &[u8], aad: &[u8]) -> Result<Vec<u8>, String> {
    if blob.len() < HEADER_LEN + 16 {
        return Err("Encrypted payload is truncated or malformed".to_string());
    }
    if &blob[..4] != BLOB_MAGIC {
        return Err("Unrecognized encrypted blob header".to_string());
    }
    if blob[4] != BLOB_VERSION {
        return Err(format!("Unsupported encrypted blob version {}", blob[4]));
    }
    let nonce = XNonce::from_slice(&blob[5..HEADER_LEN]);
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: &blob[HEADER_LEN..],
                aad,
            },
        )
        .map_err(|_| "Decryption failed (wrong passphrase or tampered data)".to_string())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct PairingEnvelope {
    kdf: KdfParams,
    blob_b64: String,
}

/// Encrypts a JSON-serializable pairing payload under a temporary pairing PIN.
pub fn seal_pairing_token<T: Serialize>(payload: &T, pairing_pin: &str) -> Result<String, String> {
    let pin = pairing_pin.trim();
    if pin.len() < 4 {
        return Err("Pairing PIN/passphrase must be at least 4 characters".to_string());
    }
    let json = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let kdf = KdfParams::generate_default();
    let key = derive_key(pin, &kdf)?;
    let encrypted = encrypt_bytes(&key, &json, AAD_PAIRING)?;
    let envelope = PairingEnvelope {
        kdf,
        blob_b64: B64.encode(encrypted),
    };
    let encoded = serde_json::to_vec(&envelope).map_err(|e| e.to_string())?;
    Ok(format!("{}{}", PAIRING_PREFIX, B64.encode(encoded)))
}

/// Decrypts a pairing token produced by [`seal_pairing_token`].
pub fn open_pairing_token<T: for<'de> Deserialize<'de>>(
    token: &str,
    pairing_pin: &str,
) -> Result<T, String> {
    let trimmed = token.trim();
    let body = trimmed
        .strip_prefix(PAIRING_PREFIX)
        .ok_or_else(|| "Invalid pairing payload format".to_string())?;
    let raw_env = B64
        .decode(body)
        .map_err(|_| "Corrupted pairing payload encoding".to_string())?;
    let envelope: PairingEnvelope =
        serde_json::from_slice(&raw_env).map_err(|_| "Malformed pairing envelope".to_string())?;
    let key = derive_key(pairing_pin.trim(), &envelope.kdf)?;
    let blob = B64
        .decode(&envelope.blob_b64)
        .map_err(|_| "Corrupted encrypted pairing data".to_string())?;
    let json = decrypt_bytes(&key, &blob, AAD_PAIRING)?;
    serde_json::from_slice(&json).map_err(|e| format!("Invalid pairing config payload: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fast_kdf() -> KdfParams {
        KdfParams {
            version: 1,
            salt_b64: B64.encode([7u8; 16]),
            m_cost_kib: 512,
            t_cost: 1,
            p_cost: 1,
        }
    }

    #[test]
    fn roundtrip_encrypt_decrypt_and_reject_wrong_passphrase_or_aad() {
        let kdf = fast_kdf();
        let right_key = derive_key("rahasia-super-aman", &kdf).unwrap();
        let wrong_key = derive_key("salah-passphrase", &kdf).unwrap();
        let secret = b"# Secret Note\nContent with unicode: \xF0\x9F\x93\x9D";

        let encrypted = encrypt_bytes(&right_key, secret, b"obj-1").unwrap();
        assert_ne!(&encrypted[HEADER_LEN..], secret);
        assert_eq!(
            decrypt_bytes(&right_key, &encrypted, b"obj-1").unwrap(),
            secret
        );
        assert!(decrypt_bytes(&wrong_key, &encrypted, b"obj-1").is_err());
        assert!(decrypt_bytes(&right_key, &encrypted, b"obj-2").is_err());
    }

    #[test]
    fn default_argon2_params_work_and_pairing_roundtrips() {
        #[derive(Serialize, Deserialize, Debug, PartialEq)]
        struct Dummy {
            vault: String,
            endpoint: String,
        }

        let token = seal_pairing_token(
            &Dummy {
                vault: "Personal".into(),
                endpoint: "https://example.r2.cloudflarestorage.com".into(),
            },
            "849201",
        )
        .unwrap();
        assert!(token.starts_with(PAIRING_PREFIX));

        let decoded: Dummy = open_pairing_token(&token, "849201").unwrap();
        assert_eq!(decoded.vault, "Personal");
        assert!(open_pairing_token::<Dummy>(&token, "000000").is_err());
    }
}
