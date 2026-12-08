use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum GitAuthMethod {
    #[default]
    None,
    Password,
    Token,
    Ssh,
}

#[derive(Default, Deserialize)]
pub struct GitAuthInput {
    pub git_auth_method: Option<GitAuthMethod>,
    pub git_username: Option<String>,
    pub git_secret: Option<String>,
}

impl GitAuthInput {
    pub fn is_specified(&self) -> bool {
        self.git_auth_method.is_some() || self.git_username.is_some() || self.git_secret.is_some()
    }
}

#[derive(Clone, Serialize, Deserialize, FromRow)]
pub struct Subscription {
    pub id: i64,
    pub name: String,
    pub url: String,
    pub subscription_type: String,
    pub branch: String,
    pub save_path: Option<String>,
    pub git_auth_method: GitAuthMethod,
    pub git_username: Option<String>,
    #[serde(skip)]
    #[sqlx(default)]
    pub(crate) git_secret: Option<String>,
    pub auto_resolve_dependencies: bool,
    pub schedule: String,
    pub enabled: bool,
    pub last_run_time: Option<DateTime<Utc>>,
    pub last_run_status: Option<String>,
    pub last_run_log: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize)]
pub struct CreateSubscription {
    pub name: String,
    pub url: String,
    #[serde(default = "default_subscription_type")]
    pub subscription_type: String,
    pub branch: Option<String>,
    pub save_path: Option<String>,
    #[serde(flatten)]
    pub git_auth: GitAuthInput,
    #[serde(default)]
    pub auto_resolve_dependencies: bool,
    pub schedule: String,
    pub enabled: Option<bool>,
}

#[derive(Deserialize)]
pub struct UpdateSubscription {
    pub name: Option<String>,
    pub url: Option<String>,
    pub subscription_type: Option<String>,
    pub branch: Option<String>,
    pub save_path: Option<String>,
    #[serde(flatten)]
    pub git_auth: GitAuthInput,
    pub auto_resolve_dependencies: Option<bool>,
    pub schedule: Option<String>,
    pub enabled: Option<bool>,
}

fn default_subscription_type() -> String {
    "git".to_string()
}
