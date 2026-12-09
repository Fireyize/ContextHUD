use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

/// Abstracts environment variable lookups so path resolution and auto-compact detection
/// can be tested hermetically without mutating process globals.
pub trait EnvLookup {
    fn get_var(&self, key: &str) -> Option<String>;
}

/// Live process environment lookup.
#[derive(Debug, Clone, Copy, Default)]
pub struct ProcessEnv;

impl EnvLookup for ProcessEnv {
    fn get_var(&self, key: &str) -> Option<String> {
        std::env::var(key).ok()
    }
}

impl<S: std::hash::BuildHasher> EnvLookup for HashMap<String, String, S> {
    fn get_var(&self, key: &str) -> Option<String> {
        self.get(key).cloned()
    }
}

fn trimmed_env(env: &dyn EnvLookup, key: &str) -> Option<String> {
    env.get_var(key)
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

/// Resolves T3 Code's `userdata` directory (`$T3_HOME/userdata` or `~/.t3/userdata`).
#[must_use]
pub fn resolve_t3_userdata_dir_with(env: &dyn EnvLookup) -> PathBuf {
    if let Some(t3_home) = trimmed_env(env, "T3_HOME") {
        return PathBuf::from(t3_home).join("userdata");
    }
    home_dir().join(".t3").join("userdata")
}

/// Resolves T3 Code's `userdata` directory from the process environment.
#[must_use]
pub fn resolve_t3_userdata_dir() -> PathBuf {
    resolve_t3_userdata_dir_with(&ProcessEnv)
}

/// Resolves T3 Code's read-only `statev2.sqlite` path.
#[must_use]
pub fn resolve_t3_sqlite_path_with(env: &dyn EnvLookup) -> PathBuf {
    resolve_t3_userdata_dir_with(env).join("statev2.sqlite")
}

/// Resolves T3 Code's read-only `statev2.sqlite` path from the process environment.
#[must_use]
pub fn resolve_t3_sqlite_path() -> PathBuf {
    resolve_t3_sqlite_path_with(&ProcessEnv)
}

/// Resolves Claude Code's config directory (`$CLAUDE_CONFIG_DIR` or `~/.claude`).
#[must_use]
pub fn resolve_claude_config_dir_with(env: &dyn EnvLookup) -> PathBuf {
    if let Some(claude_dir) = trimmed_env(env, "CLAUDE_CONFIG_DIR") {
        return PathBuf::from(claude_dir);
    }
    home_dir().join(".claude")
}

/// Resolves Claude Code's config directory from the process environment.
#[must_use]
pub fn resolve_claude_config_dir() -> PathBuf {
    resolve_claude_config_dir_with(&ProcessEnv)
}

/// Resolves Claude Code's `projects` transcript directory.
#[must_use]
pub fn resolve_claude_projects_dir_with(env: &dyn EnvLookup) -> PathBuf {
    resolve_claude_config_dir_with(env).join("projects")
}

/// Resolves Claude Code's `projects` transcript directory from the process environment.
#[must_use]
pub fn resolve_claude_projects_dir() -> PathBuf {
    resolve_claude_projects_dir_with(&ProcessEnv)
}

/// Resolves Claude Code's `settings.json` path.
#[must_use]
pub fn resolve_claude_settings_path_with(env: &dyn EnvLookup) -> PathBuf {
    resolve_claude_config_dir_with(env).join("settings.json")
}

/// Resolves Claude Code's `settings.json` path from the process environment.
#[must_use]
pub fn resolve_claude_settings_path() -> PathBuf {
    resolve_claude_settings_path_with(&ProcessEnv)
}

/// Resolves Codex's `config.toml` path (`$CODEX_HOME/config.toml` or `~/.codex/config.toml`).
#[must_use]
pub fn resolve_codex_config_path_with(env: &dyn EnvLookup) -> PathBuf {
    if let Some(codex_home) = trimmed_env(env, "CODEX_HOME") {
        return PathBuf::from(codex_home).join("config.toml");
    }
    home_dir().join(".codex").join("config.toml")
}

/// Resolves Codex's `config.toml` path from the process environment.
#[must_use]
pub fn resolve_codex_config_path() -> PathBuf {
    resolve_codex_config_path_with(&ProcessEnv)
}

/// Discovers Antigravity `brain/` directories under T3 userdata (plus optional env override).
#[must_use]
pub fn resolve_antigravity_brain_dirs_with(env: &dyn EnvLookup) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(explicit) = trimmed_env(env, "CONTEXTHUD_ANTIGRAVITY_BRAIN_DIR") {
        let path = PathBuf::from(explicit);
        if path.exists() {
            dirs.push(path);
        }
    }

    let providers_root = resolve_t3_userdata_dir_with(env)
        .join("providers")
        .join("antigravity");
    if let Ok(entries) = fs::read_dir(&providers_root) {
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() {
                continue;
            }
            let brain_dir = entry.path().join("antigravity-acp").join("brain");
            if brain_dir.exists() {
                dirs.push(brain_dir);
            }
        }
    }

    dirs
}

/// Discovers Antigravity `brain/` directories from the process environment.
#[must_use]
pub fn resolve_antigravity_brain_dirs() -> Vec<PathBuf> {
    resolve_antigravity_brain_dirs_with(&ProcessEnv)
}

/// Resolves `ContextHUD`'s own user config directory (never inside T3 Code's installation or userdata).
///
/// Respects `CONTEXTHUD_HOME` when explicitly set; otherwise uses the platform user config
/// directory (`%APPDATA%/ContextHUD`, `~/Library/Application Support/ContextHUD`, or
/// `$XDG_CONFIG_HOME/ContextHUD`).
#[must_use]
pub fn resolve_contexthud_config_dir_with(env: &dyn EnvLookup) -> PathBuf {
    if let Some(custom) = trimmed_env(env, "CONTEXTHUD_HOME") {
        return PathBuf::from(custom);
    }
    if let Some(config_root) = dirs::config_dir() {
        return config_root.join("ContextHUD");
    }
    home_dir().join(".contexthud")
}

/// Resolves `ContextHUD`'s own user config directory from the process environment.
#[must_use]
pub fn resolve_contexthud_config_dir() -> PathBuf {
    resolve_contexthud_config_dir_with(&ProcessEnv)
}

/// Resolves `ContextHUD`'s own `settings.json` path inside its user config directory.
#[must_use]
pub fn resolve_settings_path_with(env: &dyn EnvLookup) -> PathBuf {
    resolve_contexthud_config_dir_with(env).join("settings.json")
}

/// Resolves `ContextHUD`'s own `settings.json` path from the process environment.
#[must_use]
pub fn resolve_settings_path() -> PathBuf {
    resolve_settings_path_with(&ProcessEnv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_env_overrides_and_discovers_antigravity_brain_dirs() {
        let dir = tempfile::tempdir().expect("tempdir");
        let t3_home = dir.path().join("t3-home");
        let brain = t3_home
            .join("userdata")
            .join("providers")
            .join("antigravity")
            .join("acct-1")
            .join("antigravity-acp")
            .join("brain");
        fs::create_dir_all(&brain).expect("mkdir brain");

        let explicit_brain = dir.path().join("explicit-brain");
        fs::create_dir_all(&explicit_brain).expect("mkdir explicit");

        let mut env = HashMap::new();
        env.insert("T3_HOME".to_string(), t3_home.display().to_string());
        env.insert(
            "CLAUDE_CONFIG_DIR".to_string(),
            dir.path().join("claude-cfg").display().to_string(),
        );
        env.insert(
            "CODEX_HOME".to_string(),
            dir.path().join("codex-home").display().to_string(),
        );
        env.insert(
            "CONTEXTHUD_HOME".to_string(),
            dir.path().join("ctxhud-cfg").display().to_string(),
        );
        env.insert(
            "CONTEXTHUD_ANTIGRAVITY_BRAIN_DIR".to_string(),
            explicit_brain.display().to_string(),
        );

        assert_eq!(
            resolve_t3_sqlite_path_with(&env),
            t3_home.join("userdata").join("statev2.sqlite")
        );
        assert_eq!(
            resolve_claude_projects_dir_with(&env),
            dir.path().join("claude-cfg").join("projects")
        );
        assert_eq!(
            resolve_claude_settings_path_with(&env),
            dir.path().join("claude-cfg").join("settings.json")
        );
        assert_eq!(
            resolve_codex_config_path_with(&env),
            dir.path().join("codex-home").join("config.toml")
        );
        assert_eq!(
            resolve_settings_path_with(&env),
            dir.path().join("ctxhud-cfg").join("settings.json")
        );

        let brains = resolve_antigravity_brain_dirs_with(&env);
        assert_eq!(brains, vec![explicit_brain, brain]);
    }
}
