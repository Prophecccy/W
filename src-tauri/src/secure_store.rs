use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

const ALLOWED_KEYS: &[&str] = &["gdrive_session", "note_key", "groq_key", "vault_dek"];
const VAULT_DIR: &str = ".vault";
const DPAPI_ENTROPY: &[u8] = b"W-CommandCenter-Vault-v1";

static VAULT_WRITE_LOCK: Mutex<()> = Mutex::new(());
static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);
static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

#[inline(never)]
fn volatile_zero(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    std::sync::atomic::compiler_fence(Ordering::SeqCst);
}

fn volatile_zero_string(s: &mut String) {
    unsafe {
        volatile_zero(s.as_bytes_mut());
    }
}

fn write_atomic_vault_file(path: &Path, data: &[u8]) -> Result<(), String> {
    let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("vault.dpapi");
    let temp_path = path.with_file_name(format!("{file_name}.tmp.{pid}.{seq}"));
    fs::write(&temp_path, data).map_err(|e| format!("Failed to persist vault item: {e}"))?;
    fs::rename(&temp_path, path).map_err(|e| {
        let _ = fs::remove_file(&temp_path);
        format!("Failed to finalize vault item: {e}")
    })
}

fn validate_key(key: &str) -> Result<&'static str, String> {
    ALLOWED_KEYS
        .iter()
        .copied()
        .find(|allowed| *allowed == key)
        .ok_or_else(|| "Invalid secure store key".to_string())
}

fn require_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        crate::security_audit::record(
            Some(window.app_handle()),
            "HIGH",
            "VAULT_UNAUTHORIZED_WINDOW",
            window.label(),
            "main_window_required",
        );
        return Err("Unauthorized window caller for secure store".to_string());
    }
    Ok(())
}

fn vault_file_path(app: &tauri::AppHandle, key: &str) -> Result<PathBuf, String> {
    let safe_key = validate_key(key)?;
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve AppData directory: {e}"))?;
    let vault_dir = app_data.join(VAULT_DIR);
    if !vault_dir.exists() {
        fs::create_dir_all(&vault_dir).map_err(|e| format!("Failed to create vault dir: {e}"))?;
    }
    Ok(vault_dir.join(format!("{safe_key}.dpapi")))
}

#[cfg(target_os = "windows")]
pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut in_blob = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(plain.len()).map_err(|_| "Payload too large".to_string())?,
        pbData: plain.as_ptr() as *mut u8,
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: DPAPI_ENTROPY.len() as u32,
        pbData: DPAPI_ENTROPY.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptProtectData(
            &mut in_blob,
            windows::core::w!("W_Vault"),
            Some(&entropy_blob as *const _),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| format!("DPAPI CryptProtectData failed: {e}"))?;

        let protected = if !out_blob.pbData.is_null() {
            let result = if out_blob.cbData > 0 {
                let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
                let vec = slice.to_vec();
                volatile_zero(std::slice::from_raw_parts_mut(out_blob.pbData, out_blob.cbData as usize));
                Ok(vec)
            } else {
                Ok(Vec::new())
            };
            let _ = LocalFree(HLOCAL(out_blob.pbData as *mut _));
            result
        } else if out_blob.cbData == 0 {
            Ok(Vec::new())
        } else {
            Err("DPAPI CryptProtectData returned null buffer with non-zero length".to_string())
        };
        protected
    }
}

#[cfg(target_os = "windows")]
pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut in_blob = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(cipher.len()).map_err(|_| "Ciphertext too large".to_string())?,
        pbData: cipher.as_ptr() as *mut u8,
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: DPAPI_ENTROPY.len() as u32,
        pbData: DPAPI_ENTROPY.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB::default();

    unsafe {
        CryptUnprotectData(
            &mut in_blob,
            None,
            Some(&entropy_blob as *const _),
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
        .map_err(|e| format!("DPAPI CryptUnprotectData failed: {e}"))?;

        let plain = if !out_blob.pbData.is_null() {
            let result = if out_blob.cbData > 0 {
                let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
                let vec = slice.to_vec();
                volatile_zero(std::slice::from_raw_parts_mut(out_blob.pbData, out_blob.cbData as usize));
                Ok(vec)
            } else {
                Ok(Vec::new())
            };
            let _ = LocalFree(HLOCAL(out_blob.pbData as *mut _));
            result
        } else if out_blob.cbData == 0 {
            Ok(Vec::new())
        } else {
            Err("DPAPI CryptUnprotectData returned null buffer with non-zero length".to_string())
        };
        plain
    }
}

#[cfg(not(target_os = "windows"))]
pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    crate::security_audit::record(
        None,
        "WARN",
        "VAULT_NON_WINDOWS_NOOP_DPAPI",
        "native",
        "os_keystore_unavailable_plaintext_fallback",
    );
    Ok(plain.to_vec())
}

#[cfg(not(target_os = "windows"))]
pub fn dpapi_unprotect(cipher: &[u8]) -> Result<Vec<u8>, String> {
    crate::security_audit::record(
        None,
        "WARN",
        "VAULT_NON_WINDOWS_NOOP_DPAPI",
        "native",
        "os_keystore_unavailable_plaintext_fallback",
    );
    Ok(cipher.to_vec())
}

#[tauri::command]
pub async fn secure_store_set(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    key: String,
    value: String,
) -> Result<(), String> {
    require_main_window(&window)?;
    if value.len() > 262_144 {
        return Err("Vault value exceeds maximum allowed size".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = VAULT_WRITE_LOCK
            .lock()
            .map_err(|_| "Vault write lock is poisoned".to_string())?;
        let path = vault_file_path(&app, &key)?;
        let mut plaintext_bytes = value.into_bytes();
        let encrypted = dpapi_protect(&plaintext_bytes);
        volatile_zero(&mut plaintext_bytes);
        let encrypted = encrypted?;

        // Atomic unique temp-file write + rename inside AppData/.vault to avoid partial vault corruption
        write_atomic_vault_file(&path, &encrypted)
    })
    .await
    .map_err(|e| format!("Vault write task failed: {e}"))?
}

#[tauri::command]
pub async fn secure_store_get(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    key: String,
) -> Result<Option<String>, String> {
    require_main_window(&window)?;
    if key == "groq_key" {
        crate::security_audit::record(
            Some(&app),
            "HIGH",
            "VAULT_GROQ_READ_BLOCKED",
            window.label(),
            "write_only_key_export_denied",
        );
        return Err("Write-only vault key cannot be exported to WebView".to_string());
    }
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        // Hold VAULT_WRITE_LOCK while reading so concurrent atomic rename writes
        // cannot trigger Windows SharingViolation (EACCES).
        let _guard = VAULT_WRITE_LOCK
            .lock()
            .map_err(|_| "Vault write lock is poisoned".to_string())?;
        let path = vault_file_path(&app, &key)?;
        if !path.exists() {
            return Ok(None);
        }
        let bytes = fs::read(path).map_err(|e| format!("Failed to read vault item: {e}"))?;
        let mut plain = dpapi_unprotect(&bytes).map_err(|err| {
            crate::security_audit::record(
                Some(&app),
                "HIGH",
                "VAULT_DPAPI_UNPROTECT_FAILED",
                &label,
                &format!("key={}", key),
            );
            err
        })?;
        let result = String::from_utf8(plain.clone())
            .map(Some)
            .map_err(|_| "Corrupted UTF-8 data in vault".to_string());
        volatile_zero(&mut plain);
        result
    })
    .await
    .map_err(|e| format!("Vault read task failed: {e}"))?
}

#[tauri::command]
pub async fn secure_store_delete(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    key: String,
) -> Result<(), String> {
    require_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = VAULT_WRITE_LOCK
            .lock()
            .map_err(|_| "Vault write lock is poisoned".to_string())?;
        let path = vault_file_path(&app, &key)?;
        if path.exists() {
            fs::remove_file(path).map_err(|e| format!("Failed to remove vault item: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Vault delete task failed: {e}"))?
}

fn validate_loopback_redirect_uri(uri: &str) -> Result<(), String> {
    let parsed = url::Url::parse(uri).map_err(|_| "Invalid redirect_uri".to_string())?;
    if parsed.scheme() != "http" {
        return Err("Desktop redirect_uri must use http loopback".to_string());
    }
    let host = parsed.host_str().unwrap_or("");
    if host != "localhost" && host != "127.0.0.1" {
        crate::security_audit::record(
            None,
            "WARN",
            "VAULT_INVALID_REDIRECT_URI",
            "desktop",
            "non_loopback_redirect_rejected",
        );
        return Err("Desktop redirect_uri must target localhost".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Desktop redirect_uri must not contain userinfo".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Desktop redirect_uri must not contain query or fragment".to_string());
    }
    if parsed.port().is_none() {
        return Err("Desktop redirect_uri must specify an explicit loopback port".to_string());
    }
    Ok(())
}

fn parse_oauth_error_code(body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(code) = val.get("error").and_then(|v| v.as_str()) {
            let safe: String = code
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .take(64)
                .collect();
            if !safe.is_empty() {
                return safe;
            }
        }
    }
    "unknown_error".to_string()
}

fn build_http_client() -> Result<reqwest::Client, String> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .https_only(true)
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client build failed: {e}"))
}

fn get_http_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = HTTP_CLIENT.get() {
        return Ok(client);
    }
    let built = build_http_client()?;
    let _ = HTTP_CLIENT.set(built);
    HTTP_CLIENT
        .get()
        .ok_or_else(|| "HTTP client initialization failed".to_string())
}

#[tauri::command]
pub async fn oauth_exchange_desktop_code(
    window: tauri::WebviewWindow,
    client_id: String,
    code: String,
    code_verifier: String,
    redirect_uri: String,
) -> Result<serde_json::Value, String> {
    require_main_window(&window)?;
    validate_loopback_redirect_uri(&redirect_uri)?;

    if client_id.trim().is_empty() || code.trim().is_empty() || code_verifier.trim().is_empty() {
        return Err("Missing required OAuth exchange fields".to_string());
    }

    let encoded_body = {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("client_id", client_id.trim());
        form.append_pair("code", code.trim());
        form.append_pair("code_verifier", code_verifier.trim());
        form.append_pair("redirect_uri", redirect_uri.trim());
        form.append_pair("grant_type", "authorization_code");

        if let Some(secret) = option_env!("TAURI_GOOGLE_CLIENT_SECRET") {
            let trimmed = secret.trim();
            if !trimmed.is_empty() {
                form.append_pair("client_secret", trimmed);
            }
        }

        form.finish()
    };

    let client = get_http_client()?;
    let res = client
        .post("https://oauth2.googleapis.com/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(encoded_body)
        .send()
        .await
        .map_err(|e| format!("OAuth token request failed: {e}"))?;

    let status = res.status();
    let body_text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        let error_code = parse_oauth_error_code(&body_text);
        return Err(format!("OAuth token endpoint returned HTTP {}: {}", status.as_u16(), error_code));
    }

    serde_json::from_str::<serde_json::Value>(&body_text)
        .map_err(|e| format!("Invalid OAuth token JSON: {e}"))
}

#[tauri::command]
pub async fn oauth_refresh_desktop_token(
    window: tauri::WebviewWindow,
    client_id: String,
    refresh_token: String,
) -> Result<serde_json::Value, String> {
    require_main_window(&window)?;
    if client_id.trim().is_empty() || refresh_token.trim().is_empty() {
        return Err("Missing required OAuth refresh fields".to_string());
    }

    let encoded_body = {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("client_id", client_id.trim());
        form.append_pair("refresh_token", refresh_token.trim());
        form.append_pair("grant_type", "refresh_token");

        if let Some(secret) = option_env!("TAURI_GOOGLE_CLIENT_SECRET") {
            let trimmed = secret.trim();
            if !trimmed.is_empty() {
                form.append_pair("client_secret", trimmed);
            }
        }

        form.finish()
    };

    let client = get_http_client()?;
    let res = client
        .post("https://oauth2.googleapis.com/token")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(encoded_body)
        .send()
        .await
        .map_err(|e| format!("OAuth refresh request failed: {e}"))?;

    let status = res.status();
    let body_text = res.text().await.unwrap_or_default();
    if !status.is_success() {
        let error_code = parse_oauth_error_code(&body_text);
        return Err(format!("OAuth refresh endpoint returned HTTP {}: {}", status.as_u16(), error_code));
    }

    serde_json::from_str::<serde_json::Value>(&body_text)
        .map_err(|e| format!("Invalid OAuth refresh JSON: {e}"))
}

// ─── Write-Only DPAPI Groq API Key Vault & Native Proxy ──────────────────────

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroqKeyStatus {
    pub has_key: bool,
    pub masked_hint: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroqTestResult {
    pub valid: bool,
    pub error: Option<String>,
}

fn sanitize_uid(uid: &str) -> String {
    let cleaned: String = uid
        .chars()
        .take(128)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "local_user".to_string()
    } else {
        cleaned
    }
}

fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "••••••••".to_string();
    }
    let prefix: String = chars[..4].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}••••{suffix}")
}

fn read_groq_map_internal(app: &tauri::AppHandle) -> Result<std::collections::HashMap<String, String>, String> {
    let path = vault_file_path(app, "groq_key")?;
    if !path.exists() {
        return Ok(std::collections::HashMap::new());
    }
    let bytes = fs::read(path).map_err(|e| format!("Failed to read Groq vault: {e}"))?;
    let mut plain = dpapi_unprotect(&bytes).map_err(|err| {
        crate::security_audit::record(
            Some(app),
            "HIGH",
            "VAULT_GROQ_CORRUPTED",
            "native",
            "groq_vault_dpapi_unprotect_failed",
        );
        err
    })?;
    let map_result = match std::str::from_utf8(&plain) {
        Ok(s) => serde_json::from_str::<std::collections::HashMap<String, String>>(s).map_err(|_| {
            crate::security_audit::record(
                Some(app),
                "HIGH",
                "VAULT_GROQ_CORRUPTED",
                "native",
                "groq_vault_invalid_json",
            );
            "Corrupted JSON data in Groq vault".to_string()
        }),
        Err(_) => {
            crate::security_audit::record(
                Some(app),
                "HIGH",
                "VAULT_GROQ_CORRUPTED",
                "native",
                "groq_vault_invalid_utf8",
            );
            Err("Corrupted UTF-8 data in Groq vault".to_string())
        }
    };
    volatile_zero(&mut plain);
    map_result
}

fn write_groq_map_internal(
    app: &tauri::AppHandle,
    map: &std::collections::HashMap<String, String>,
) -> Result<(), String> {
    let path = vault_file_path(app, "groq_key")?;
    let serialized = serde_json::to_string(map).map_err(|e| format!("Failed to serialize Groq vault: {e}"))?;
    let mut plaintext_bytes = serialized.into_bytes();
    let encrypted = dpapi_protect(&plaintext_bytes);
    volatile_zero(&mut plaintext_bytes);
    let encrypted = encrypted?;

    write_atomic_vault_file(&path, &encrypted)
}

#[tauri::command]
pub async fn groq_save_key(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    uid: String,
    api_key: String,
) -> Result<GroqKeyStatus, String> {
    require_main_window(&window)?;
    if api_key.len() > 512 {
        return Err("API key exceeds maximum allowed length".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = VAULT_WRITE_LOCK
            .lock()
            .map_err(|_| "Vault write lock is poisoned".to_string())?;
        let safe_uid = sanitize_uid(&uid);
        let mut trimmed = api_key.trim().to_string();
        let mut map = read_groq_map_internal(&app)?;

        let status = if trimmed.is_empty() {
            map.remove(&safe_uid);
            GroqKeyStatus {
                has_key: false,
                masked_hint: String::new(),
            }
        } else {
            let hint = mask_api_key(&trimmed);
            map.insert(safe_uid, trimmed.clone());
            GroqKeyStatus {
                has_key: true,
                masked_hint: hint,
            }
        };

        volatile_zero_string(&mut trimmed);
        let write_res = write_groq_map_internal(&app, &map);
        for val in map.values_mut() {
            volatile_zero_string(val);
        }
        write_res?;
        Ok(status)
    })
    .await
    .map_err(|e| format!("Groq vault write task failed: {e}"))?
}

#[tauri::command]
pub async fn groq_get_key_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    uid: String,
) -> Result<GroqKeyStatus, String> {
    require_main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        // Hold VAULT_WRITE_LOCK while reading so concurrent atomic rename writes cannot EACCES on Windows.
        let _guard = VAULT_WRITE_LOCK
            .lock()
            .map_err(|_| "Vault write lock is poisoned".to_string())?;
        let safe_uid = sanitize_uid(&uid);
        let mut map = read_groq_map_internal(&app)?;
        let status = if let Some(key) = map.get(&safe_uid) {
            let trimmed = key.trim();
            if !trimmed.is_empty() {
                GroqKeyStatus {
                    has_key: true,
                    masked_hint: mask_api_key(trimmed),
                }
            } else {
                GroqKeyStatus {
                    has_key: false,
                    masked_hint: String::new(),
                }
            }
        } else {
            GroqKeyStatus {
                has_key: false,
                masked_hint: String::new(),
            }
        };
        for val in map.values_mut() {
            volatile_zero_string(val);
        }
        Ok(status)
    })
    .await
    .map_err(|e| format!("Groq vault status task failed: {e}"))?
}

#[tauri::command]
pub async fn groq_test_key(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    uid: String,
    candidate_key: Option<String>,
) -> Result<GroqTestResult, String> {
    require_main_window(&window)?;

    if let Some(ref k) = candidate_key {
        if k.len() > 512 {
            return Err("API key exceeds maximum allowed length".to_string());
        }
    }

    let mut api_key = match candidate_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(k) => k.to_string(),
        None => {
            let safe_uid = sanitize_uid(&uid);
            let app_clone = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _guard = VAULT_WRITE_LOCK
                    .lock()
                    .map_err(|_| "Vault write lock is poisoned".to_string())?;
                let mut map = read_groq_map_internal(&app_clone)?;
                let found = map.remove(&safe_uid);
                for val in map.values_mut() {
                    volatile_zero_string(val);
                }
                Ok::<Option<String>, String>(found)
            })
            .await
            .map_err(|e| format!("Groq vault read task failed: {e}"))??
            .unwrap_or_default()
        }
    };

    if api_key.trim().is_empty() {
        volatile_zero_string(&mut api_key);
        return Ok(GroqTestResult {
            valid: false,
            error: Some("API key is required.".to_string()),
        });
    }

    let client = match get_http_client() {
        Ok(c) => c,
        Err(e) => {
            volatile_zero_string(&mut api_key);
            return Err(e);
        }
    };
    let mut auth_header = format!("Bearer {}", api_key.trim());
    volatile_zero_string(&mut api_key);

    let req = client
        .get("https://api.groq.com/openai/v1/models")
        .header(reqwest::header::AUTHORIZATION, &auth_header);
    volatile_zero_string(&mut auth_header);

    match req.send().await {
        Ok(res) => {
            let status = res.status();
            if status.is_success() {
                Ok(GroqTestResult { valid: true, error: None })
            } else if status.as_u16() == 401 {
                Ok(GroqTestResult {
                    valid: false,
                    error: Some("Invalid API key.".to_string()),
                })
            } else {
                Ok(GroqTestResult {
                    valid: false,
                    error: Some(format!("Verification failed with HTTP {}.", status.as_u16())),
                })
            }
        }
        Err(e) => Ok(GroqTestResult {
            valid: false,
            error: Some(format!("Network error verifying API key: {e}")),
        }),
    }
}

#[tauri::command]
pub async fn groq_transcribe_audio(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    uid: String,
    audio_bytes: Vec<u8>,
    mime_type: String,
    language: Option<String>,
    prompt: Option<String>,
) -> Result<String, String> {
    require_main_window(&window)?;

    const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;
    if audio_bytes.is_empty() || audio_bytes.len() > MAX_AUDIO_BYTES {
        return Err("Audio payload size is out of allowable bounds (1B..25MB).".to_string());
    }

    let safe_uid = sanitize_uid(&uid);
    let app_clone = app.clone();
    let mut api_key = tauri::async_runtime::spawn_blocking(move || {
        let _guard = VAULT_WRITE_LOCK
            .lock()
            .map_err(|_| "Vault write lock is poisoned".to_string())?;
        let mut map = read_groq_map_internal(&app_clone)?;
        let found = map.remove(&safe_uid).unwrap_or_default();
        for val in map.values_mut() {
            volatile_zero_string(val);
        }
        Ok::<String, String>(found)
    })
    .await
    .map_err(|e| format!("Groq vault read task failed: {e}"))??;

    if api_key.trim().is_empty() {
        volatile_zero_string(&mut api_key);
        return Err("Groq API key is missing. Add your key in Settings -> Data & System.".to_string());
    }

    let (ext, safe_mime) = if mime_type.to_ascii_lowercase().contains("mp4") {
        ("mp4", "audio/mp4")
    } else if mime_type.to_ascii_lowercase().contains("ogg") {
        ("ogg", "audio/ogg")
    } else if mime_type.to_ascii_lowercase().contains("wav") {
        ("wav", "audio/wav")
    } else {
        ("webm", "audio/webm")
    };

    let file_part = match reqwest::multipart::Part::bytes(audio_bytes)
        .file_name(format!("recording.{ext}"))
        .mime_str(safe_mime)
    {
        Ok(p) => p,
        Err(e) => {
            volatile_zero_string(&mut api_key);
            return Err(format!("Invalid audio MIME metadata: {e}"));
        }
    };

    let mut form = reqwest::multipart::Form::new()
        .part("file", file_part)
        .text("model", "whisper-large-v3")
        .text("response_format", "json")
        .text("temperature", "0");

    if let Some(lang) = language {
        let trimmed_lang = lang.trim().to_string();
        if !trimmed_lang.is_empty() {
            if trimmed_lang.len() > 16
                || !trimmed_lang
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-')
            {
                volatile_zero_string(&mut api_key);
                return Err("Invalid transcription language code.".to_string());
            }
            form = form.text("language", trimmed_lang);
        }
    }

    if let Some(p) = prompt {
        let sanitized: String = p
            .chars()
            .filter(|c| !c.is_control() || *c == ' ')
            .take(500)
            .collect();
        if !sanitized.is_empty() {
            form = form.text("prompt", sanitized);
        }
    }

    let client = match get_http_client() {
        Ok(c) => c,
        Err(e) => {
            volatile_zero_string(&mut api_key);
            return Err(e);
        }
    };
    let mut auth_header = format!("Bearer {}", api_key.trim());
    volatile_zero_string(&mut api_key);

    let req = client
        .post("https://api.groq.com/openai/v1/audio/transcriptions")
        .header(reqwest::header::AUTHORIZATION, &auth_header)
        .multipart(form);
    volatile_zero_string(&mut auth_header);

    let response = req
        .send()
        .await
        .map_err(|e| format!("Groq transcription request failed: {e}"))?;

    let status = response.status();
    let body_text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        if status.as_u16() == 401 {
            return Err("Invalid Groq API key. Please check your key in Settings.".to_string());
        }
        if status.as_u16() == 429 {
            return Err("Groq rate limit exceeded. Please wait a moment and try again.".to_string());
        }
        return Err(format!("Groq transcription failed ({}).", status.as_u16()));
    }

    let parsed: serde_json::Value = serde_json::from_str(&body_text)
        .map_err(|e| format!("Invalid Groq transcription response: {e}"))?;
    Ok(parsed
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_vault_key_allowlist() {
        assert_eq!(validate_key("note_key").unwrap(), "note_key");
        assert_eq!(validate_key("gdrive_session").unwrap(), "gdrive_session");
        assert_eq!(validate_key("groq_key").unwrap(), "groq_key");
        assert_eq!(validate_key("vault_dek").unwrap(), "vault_dek");
        assert!(validate_key("../secret").is_err());
        assert!(validate_key("arbitrary").is_err());
    }

    #[test]
    fn rejects_non_loopback_redirect_uris() {
        assert!(validate_loopback_redirect_uri("http://localhost:12345").is_ok());
        assert!(validate_loopback_redirect_uri("http://127.0.0.1:4567").is_ok());
        assert!(validate_loopback_redirect_uri("https://evil.com/cb").is_err());
        assert!(validate_loopback_redirect_uri("http://evil.com:1234").is_err());
        assert!(validate_loopback_redirect_uri("http://user:pass@127.0.0.1:4567").is_err());
        assert!(validate_loopback_redirect_uri("http://127.0.0.1:4567?next=evil").is_err());
        assert!(validate_loopback_redirect_uri("http://127.0.0.1:4567#frag").is_err());
        assert!(validate_loopback_redirect_uri("http://127.0.0.1").is_err());
        assert!(validate_loopback_redirect_uri("http://localhost/cb").is_err());
    }

    #[test]
    fn dpapi_round_trip_protects_and_unprotects_secret() {
        let secret = b"{\"refreshToken\":\"1//test-secret\"}";
        let protected = dpapi_protect(secret).expect("dpapi_protect failed");
        #[cfg(target_os = "windows")]
        assert_ne!(protected.as_slice(), secret);
        let recovered = dpapi_unprotect(&protected).expect("dpapi_unprotect failed");
        assert_eq!(recovered.as_slice(), secret);
    }
}
