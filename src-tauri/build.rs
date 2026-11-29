use std::fs;
use std::path::Path;

fn load_secret_from_dotenv() -> Option<String> {
    let keys = [
        "TAURI_GOOGLE_CLIENT_SECRET",
        "GOOGLE_CLIENT_SECRET",
        "VITE_GOOGLE_CLIENT_SECRET",
    ];
    for rel_path in ["../.env.local", "../.env"] {
        let path = Path::new(rel_path);
        println!("cargo:rerun-if-changed={}", path.display());
        let Ok(contents) = fs::read_to_string(path) else {
            continue;
        };
        for target_key in keys {
            for line in contents.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    continue;
                }
                if let Some((k, v)) = trimmed.split_once('=') {
                    if k.trim() == target_key {
                        let clean = v.trim().trim_matches('"').trim_matches('\'').trim();
                        if !clean.is_empty() {
                            return Some(clean.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

fn main() {
    println!("cargo:rerun-if-env-changed=TAURI_GOOGLE_CLIENT_SECRET");
    let has_env_secret = std::env::var("TAURI_GOOGLE_CLIENT_SECRET")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);

    if !has_env_secret {
        if let Some(secret) = load_secret_from_dotenv() {
            println!("cargo:rustc-env=TAURI_GOOGLE_CLIENT_SECRET={secret}");
        }
    }

    tauri_build::build()
}
