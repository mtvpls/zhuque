use anyhow::Result;
use sqlx::{sqlite::SqlitePoolOptions, SqlitePool};
use std::path::Path;

pub async fn init_db(database_url: &str) -> Result<SqlitePool> {
    // 确保数据库文件所在目录存在
    if let Some(parent) = Path::new(database_url.trim_start_matches("sqlite://")).parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    let pool = SqlitePoolOptions::new()
        .max_connections(20)
        .acquire_timeout(std::time::Duration::from_secs(30))
        .idle_timeout(std::time::Duration::from_secs(300))
        .connect(&format!("{}?mode=rwc", database_url))
        .await?;

    // 启用 WAL 模式（Write-Ahead Logging）- 关键！允许并发读写
    sqlx::query("PRAGMA journal_mode = WAL")
        .execute(&pool)
        .await?;

    // 设置繁忙超时（毫秒）- 避免立即失败
    sqlx::query("PRAGMA busy_timeout = 5000")
        .execute(&pool)
        .await?;

    // 同步模式设置为 NORMAL（平衡性能和安全性）
    sqlx::query("PRAGMA synchronous = NORMAL")
        .execute(&pool)
        .await?;

    // 启用增量自动压缩
    sqlx::query("PRAGMA auto_vacuum = INCREMENTAL")
        .execute(&pool)
        .await?;

    // 设置页面大小（在创建表之前设置，只对新数据库生效）
    sqlx::query("PRAGMA page_size = 4096")
        .execute(&pool)
        .await?;

    // 创建任务分组表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS task_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            description TEXT,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    // 创建表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            command TEXT NOT NULL,
            cron TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'cron',
            enabled BOOLEAN NOT NULL DEFAULT 1,
            env TEXT,
            pre_command TEXT,
            post_command TEXT,
            group_id INTEGER,
            startup_supplement_enabled BOOLEAN NOT NULL DEFAULT 0,
            last_run_at DATETIME,
            last_run_duration INTEGER,
            next_run_at DATETIME,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (group_id) REFERENCES task_groups(id) ON DELETE SET NULL
        )
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL,
            output TEXT NOT NULL,
            status TEXT NOT NULL,
            duration INTEGER,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
        )
        "#,
    )
    .execute(&pool)
    .await?;

    // 创建索引
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_logs_task_id ON logs(task_id)")
        .execute(&pool)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_logs_created_at ON logs(created_at)")
        .execute(&pool)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_tasks_group_id ON tasks(group_id)")
        .execute(&pool)
        .await?;

    // 创建依赖表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS dependences (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type INTEGER NOT NULL,
            status INTEGER NOT NULL DEFAULT 0,
            log TEXT,
            remark TEXT,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_dependences_type ON dependences(type)")
        .execute(&pool)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_dependences_status ON dependences(status)")
        .execute(&pool)
        .await?;

    // 创建环境变量表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS env_vars (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT NOT NULL UNIQUE,
            value TEXT NOT NULL,
            remark TEXT,
            enabled BOOLEAN NOT NULL DEFAULT 1,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    // 添加enabled字段（如果表已存在）
    sqlx::query("ALTER TABLE env_vars ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT 1")
        .execute(&pool)
        .await
        .ok(); // 忽略错误，字段可能已存在

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_env_vars_key ON env_vars(key)")
        .execute(&pool)
        .await?;

    // 创建订阅表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS subscriptions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            url TEXT NOT NULL,
            subscription_type TEXT NOT NULL DEFAULT 'git',
            branch TEXT NOT NULL DEFAULT 'main',
            save_path TEXT,
            git_auth_method TEXT NOT NULL DEFAULT 'none',
            git_username TEXT,
            git_secret TEXT,
            auto_resolve_dependencies BOOLEAN NOT NULL DEFAULT 0,
            schedule TEXT NOT NULL,
            enabled BOOLEAN NOT NULL DEFAULT 1,
            last_run_time DATETIME,
            last_run_status TEXT,
            last_run_log TEXT,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_subscriptions_enabled ON subscriptions(enabled)")
        .execute(&pool)
        .await?;

    // 订阅字段迁移：兼容已有数据库
    let subscription_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('subscriptions')")
            .fetch_all(&pool)
            .await?;
    for (name, definition) in [
        ("subscription_type", "TEXT NOT NULL DEFAULT 'git'"),
        ("save_path", "TEXT"),
        ("auto_resolve_dependencies", "BOOLEAN NOT NULL DEFAULT 0"),
        ("git_auth_method", "TEXT NOT NULL DEFAULT 'none'"),
        ("git_username", "TEXT"),
        ("git_secret", "TEXT"),
    ] {
        if !subscription_columns.iter().any(|column| column == name) {
            sqlx::query(&format!("ALTER TABLE subscriptions ADD COLUMN {name} {definition}"))
                .execute(&pool)
                .await?;
        }
    }

    // 创建系统配置表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS system_configs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            key TEXT NOT NULL UNIQUE,
            value TEXT NOT NULL,
            description TEXT,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_system_configs_key ON system_configs(key)")
        .execute(&pool)
        .await?;

    // 迁移：添加 type 列（如果不存在）
    let _ = sqlx::query("ALTER TABLE tasks ADD COLUMN type TEXT NOT NULL DEFAULT 'cron'")
        .execute(&pool)
        .await;

    // 数据库迁移：添加 working_dir 字段到 tasks 表
    sqlx::query("ALTER TABLE tasks ADD COLUMN working_dir TEXT")
        .execute(&pool)
        .await
        .ok(); // 忽略错误，字段可能已存在

    // 数据库迁移：添加 notification 字段到 tasks 表（任务级通知配置）
    sqlx::query("ALTER TABLE tasks ADD COLUMN notification TEXT")
        .execute(&pool)
        .await
        .ok(); // 忽略错误，字段可能已存在

    // 数据库迁移：添加 timeout 字段到 tasks 表（任务执行超时，0 表示不超时）
    sqlx::query("ALTER TABLE tasks ADD COLUMN timeout INTEGER NOT NULL DEFAULT 0")
        .execute(&pool)
        .await
        .ok(); // 忽略错误，字段可能已存在

    sqlx::query("ALTER TABLE tasks ADD COLUMN startup_supplement_enabled BOOLEAN NOT NULL DEFAULT 0")
        .execute(&pool)
        .await
        .ok();

    // 数据库迁移：添加 duration 字段到 logs 表
    sqlx::query("ALTER TABLE logs ADD COLUMN duration INTEGER")
        .execute(&pool)
        .await
        .ok(); // 忽略错误，字段可能已存在

    // AI 多会话与消息记录
    sqlx::query(r#"
        CREATE TABLE IF NOT EXISTS ai_sessions (
            id TEXT PRIMARY KEY,
            user_key TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '新会话',
            directory_path TEXT,
            file_path TEXT,
            active_job_id TEXT,
            model TEXT,
            context_tokens INTEGER,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    "#).execute(&pool).await?;
    sqlx::query("ALTER TABLE ai_sessions ADD COLUMN context_tokens INTEGER")
        .execute(&pool)
        .await
        .ok();
    sqlx::query("ALTER TABLE ai_sessions ADD COLUMN model TEXT")
        .execute(&pool)
        .await
        .ok();
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_ai_sessions_user_updated ON ai_sessions(user_key, updated_at DESC)").execute(&pool).await?;
    sqlx::query(r#"
        CREATE TABLE IF NOT EXISTS ai_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            metadata TEXT,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (session_id) REFERENCES ai_sessions(id) ON DELETE CASCADE
        )
    "#).execute(&pool).await?;
    sqlx::query("ALTER TABLE ai_messages ADD COLUMN metadata TEXT")
        .execute(&pool)
        .await
        .ok();
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_ai_messages_session ON ai_messages(session_id, id)").execute(&pool).await?;

    // 执行增量压缩回收空间
    sqlx::query("PRAGMA incremental_vacuum")
        .execute(&pool)
        .await
        .ok(); // 忽略错误

    // 插入默认配置（如果不存在）
    sqlx::query(
        r#"
        INSERT OR IGNORE INTO system_configs (key, value, description)
        VALUES ('log_retention_days', '30', '日志保留天数')
        "#,
    )
    .execute(&pool)
    .await
    .ok();

    sqlx::query(
        r#"
        INSERT OR IGNORE INTO system_configs (key, value, description)
        VALUES ('ai_session_retention_days', '7', 'AI 会话无活动保留天数')
        "#,
    )
    .execute(&pool)
    .await
    .ok();

    // 创建用户表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)")
        .execute(&pool)
        .await?;

    // 创建登录日志表
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS login_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            ip_address TEXT NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_login_logs_username ON login_logs(username)")
        .execute(&pool)
        .await?;

    sqlx::query("CREATE INDEX IF NOT EXISTS idx_login_logs_created_at ON login_logs(created_at)")
        .execute(&pool)
        .await?;

    // 数据迁移：从环境变量迁移到数据库（一次性操作）
    migrate_auth_from_env(&pool).await?;

    Ok(pool)
}

use bcrypt::{hash, DEFAULT_COST};
use tracing::info;

async fn migrate_auth_from_env(pool: &SqlitePool) -> Result<()> {
    // 检查是否已有用户
    let count: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
        .fetch_one(pool)
        .await?;

    if count.0 > 0 {
        info!("Users table already has data, skipping migration");
        return Ok(());
    }

    // 从环境变量读取（仅用于一次性迁移）
    let username = std::env::var("AUTH_USERNAME").ok();
    let password = std::env::var("AUTH_PASSWORD").ok();

    if let (Some(username), Some(password)) = (username, password) {
        info!("Migrating credentials from environment variables to database");

        let password_hash = hash(&password, DEFAULT_COST)
            .map_err(|e| anyhow::anyhow!("Failed to hash password: {}", e))?;

        sqlx::query("INSERT INTO users (username, password_hash) VALUES (?, ?)")
            .bind(&username)
            .bind(&password_hash)
            .execute(pool)
            .await?;

        info!("✓ Migration completed: user '{}' created", username);
        info!("⚠ Please remove AUTH_USERNAME and AUTH_PASSWORD from environment variables");
        info!("  These variables are now deprecated and will not be used in future startups");
    } else {
        info!("No environment variables found, initial setup will be required");
    }

    Ok(())
}
