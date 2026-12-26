use std::fs;
use std::path::{Path, PathBuf};

fn is_writable_dir(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".sciread_write_test");
    if fs::write(&probe, b"ok").is_ok() {
        let _ = fs::remove_file(&probe);
        true
    } else {
        false
    }
}

pub fn get_app_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

pub fn get_user_data_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("SCIREAD_DATA_DIR") {
        let p = PathBuf::from(override_dir);
        let _ = fs::create_dir_all(&p);
        return p;
    }

    let app_dir = get_app_dir();
    let portable_data = app_dir.join("data");
    let has_portable_marker = portable_data.exists()
        || app_dir.join("config.yaml").exists()
        || app_dir.join("portable.flag").exists();

    if has_portable_marker && is_writable_dir(&portable_data) {
        return portable_data;
    }

    #[cfg(target_os = "windows")]
    let base = dirs::config_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join("AppData").join("Roaming"))
        .join("SciRead");

    #[cfg(target_os = "macos")]
    let base = dirs::config_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join("Library").join("Application Support"))
        .join("SciRead");

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let base = dirs::config_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".config"))
        .join("sciread");

    let _ = fs::create_dir_all(&base);
    base
}

pub fn get_config_path() -> PathBuf {
    if let Ok(override_cfg) = std::env::var("SCIREAD_CONFIG") {
        return PathBuf::from(override_cfg);
    }
    let app_cfg = get_app_dir().join("config.yaml");
    if app_cfg.exists() {
        return app_cfg;
    }
    get_user_data_dir().join("config.yaml")
}

pub fn get_cache_db_path() -> PathBuf {
    get_user_data_dir().join("translations.sqlite3")
}

pub fn get_state_path() -> PathBuf {
    get_user_data_dir().join("state.json")
}
