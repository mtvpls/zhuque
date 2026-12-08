use crate::models::{GitAuthInput, GitAuthMethod, Subscription};
use anyhow::{bail, Context, Result};
use reqwest::Url;
use std::io::Write;
use std::path::Path;
use std::process::Output;
use tempfile::NamedTempFile;
use tokio::process::Command;

const CREDENTIAL_HELPER: &str = r#"!f() { if [ "$1" = get ]; then git credential-store --file "$ZHUQUE_GIT_CREDENTIAL_FILE" get; fi; }; f"#;
const SSH_COMMAND: &str = r#"ssh -F none -i "$ZHUQUE_GIT_CREDENTIAL_FILE" -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o StrictHostKeyChecking=accept-new -o UpdateHostKeys=no"#;
const DEFAULT_TOKEN_USERNAME: &str = "oauth2";

#[derive(Default)]
pub(super) struct GitCredentials {
    pub method: GitAuthMethod,
    pub username: Option<String>,
    pub secret: Option<String>,
}

impl GitCredentials {
    pub fn resolve(
        subscription_type: &str,
        url: &str,
        input: GitAuthInput,
        current: Option<&Subscription>,
    ) -> Result<Self> {
        let method = input
            .git_auth_method
            .or_else(|| current.map(|sub| sub.git_auth_method))
            .unwrap_or_default();
        if subscription_type != "git" || method == GitAuthMethod::None {
            return Ok(Self::default());
        }

        let same_method = current.filter(|sub| sub.git_auth_method == method);
        let secret = input
            .git_secret
            .filter(|secret| !secret.trim().is_empty())
            .or_else(|| {
                same_method
                    .filter(|sub| sub.url.trim() == url.trim())
                    .and_then(|sub| sub.git_secret.clone())
            })
            .context("Git 认证必须填写凭据；更改仓库地址或认证方式时需重新填写")?;

        let username = match method {
            GitAuthMethod::Ssh => {
                if !is_ssh_url(url.trim()) {
                    bail!("Git 认证使用私钥时必须填写 SSH 仓库地址");
                }
                None
            }
            GitAuthMethod::Password | GitAuthMethod::Token => {
                http_url(url)?;
                let username = input
                    .git_username
                    .or_else(|| same_method.and_then(|sub| sub.git_username.clone()))
                    .map(|username| username.trim().to_owned())
                    .filter(|username| !username.is_empty());
                if method == GitAuthMethod::Password && username.is_none() {
                    bail!("Git 认证使用密码时必须填写用户名");
                }
                if username
                    .as_deref()
                    .is_some_and(|name| name.contains([':', '\n', '\r', '\0']))
                    || secret.contains(['\n', '\r', '\0'])
                {
                    bail!("Git 认证的用户名或凭据包含不支持的字符");
                }
                username
            }
            GitAuthMethod::None => unreachable!(),
        };

        Ok(Self {
            method,
            username,
            secret: Some(secret),
        })
    }
}

fn http_url(address: &str) -> Result<Url> {
    let url = Url::parse(address.trim())
        .ok()
        .filter(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        })
        .context(
            "Git 认证使用密码或 Token 时必须填写不含凭据、查询参数或片段的 HTTP 或 HTTPS 仓库地址",
        )?;
    Ok(url)
}

fn is_ssh_url(address: &str) -> bool {
    if address.contains("://") {
        return Url::parse(address).is_ok_and(|url| {
            url.scheme() == "ssh"
                && url.host().is_some()
                && url.password().is_none()
                && !matches!(url.path(), "" | "/")
                && url.query().is_none()
                && url.fragment().is_none()
        });
    }

    let separator = address
        .find("]:")
        .filter(|&end| address[..end].contains('['))
        .map(|end| end + 1)
        .or_else(|| address.find(':'));
    separator.is_some_and(|index| {
        let (authority, path) = address.split_at(index);
        let host = authority.rsplit('@').next().unwrap_or_default();
        !host.is_empty()
            && !host.starts_with('-')
            && !authority.contains(['/', '\\'])
            && !authority.chars().any(char::is_whitespace)
            && path.len() > 1
            && !path.starts_with("::")
    })
}

pub(super) struct GitRemote {
    url: String,
    method: GitAuthMethod,
    credential_file: Option<NamedTempFile>,
}

impl GitRemote {
    pub fn new(sub: &Subscription) -> Result<Self> {
        let method = sub.git_auth_method;
        if method == GitAuthMethod::None {
            return Ok(Self {
                url: sub.url.clone(),
                method,
                credential_file: None,
            });
        }

        let secret = sub
            .git_secret
            .as_deref()
            .context("Git 认证凭据缺失，请重新填写")?;
        let mut credential_file = tempfile::Builder::new()
            .prefix("zhuque-git-")
            .tempfile()
            .context("创建 Git 认证临时文件失败")?;
        let url = if method == GitAuthMethod::Ssh {
            if !is_ssh_url(sub.url.trim()) {
                bail!("Git 认证使用私钥时必须填写 SSH 仓库地址");
            }
            writeln!(credential_file, "{}", secret.trim().replace("\r\n", "\n"))
                .context("写入 SSH 私钥临时文件失败")?;
            sub.url.trim().to_owned()
        } else {
            let url = http_url(&sub.url)?;
            let scheme = url.scheme();
            let username = sub
                .git_username
                .as_deref()
                .unwrap_or(DEFAULT_TOKEN_USERNAME);
            writeln!(
                credential_file,
                "{scheme}://{}:{}@{}",
                urlencoding::encode(username),
                urlencoding::encode(secret),
                &url.as_str()[scheme.len() + "://".len()..],
            )
            .context("写入 Git 凭据临时文件失败")?;
            url.into()
        };
        Ok(Self {
            url,
            method,
            credential_file: Some(credential_file),
        })
    }

    pub fn authenticated(&self) -> bool {
        self.credential_file.is_some()
    }

    fn command(&self) -> Command {
        let mut command = Command::new("git");
        command.kill_on_drop(true);
        if let Some(file) = &self.credential_file {
            command
                .env("ZHUQUE_GIT_CREDENTIAL_FILE", file.path())
                .env("GIT_TERMINAL_PROMPT", "0")
                .env_remove("GIT_ASKPASS")
                .env_remove("SSH_ASKPASS")
                .env_remove("GIT_TRACE_CURL")
                .env_remove("GIT_CURL_VERBOSE")
                .env_remove("GIT_CONFIG_PARAMETERS");
            if self.method == GitAuthMethod::Ssh {
                command
                    .env("GIT_ALLOW_PROTOCOL", "ssh")
                    .env("GIT_SSH_COMMAND", SSH_COMMAND)
                    .env("GIT_SSH_VARIANT", "ssh");
            } else {
                let scheme = if self.url.starts_with("http://") {
                    "http"
                } else {
                    "https"
                };
                let settings = [
                    ("credential.helper".to_owned(), ""),
                    (format!("credential.{}.helper", self.url), CREDENTIAL_HELPER),
                    (format!("credential.{}.useHttpPath", self.url), "true"),
                    (format!("http.{}.followRedirects", self.url), "false"),
                ];
                command
                    .env("GIT_ALLOW_PROTOCOL", scheme)
                    .env("GIT_SSL_NO_VERIFY", "0")
                    .env("GIT_CONFIG_COUNT", settings.len().to_string())
                    .args(["-c", "http.followRedirects=false", "-c", "core.askPass="]);
                for (index, (key, value)) in settings.into_iter().enumerate() {
                    command
                        .env(format!("GIT_CONFIG_KEY_{index}"), key)
                        .env(format!("GIT_CONFIG_VALUE_{index}"), value);
                }
            }
        }
        command
    }

    pub async fn clone_into(&self, target: &Path, branch: &str) -> std::io::Result<Output> {
        let mut command = self.command();
        command.args(["clone", "--depth=1", "--branch", branch]);
        if self.authenticated() {
            command.arg("--no-recurse-submodules");
        }
        command.args(["--", &self.url]).arg(target).output().await
    }

    pub async fn pull(&self, target: &Path, branch: &str) -> std::io::Result<Output> {
        let mut command = self.command();
        command.arg("-C").arg(target).arg("pull");
        if self.authenticated() {
            command.args(["--no-recurse-submodules", "--", &self.url, branch]);
        }
        command.output().await
    }

    pub fn failure_message(&self, output: &Output) -> &'static str {
        if self.method == GitAuthMethod::Ssh {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("Host key verification failed") {
                "Git SSH 拉取失败：仓库主机密钥校验未通过，请核验主机指纹"
            } else {
                "Git SSH 拉取失败：请检查仓库地址、分支、部署私钥和仓库访问权限"
            }
        } else if self.url.starts_with("http://") {
            "Git HTTP 拉取失败：请检查仓库地址、分支和凭据权限"
        } else {
            "Git HTTPS 拉取失败：请检查仓库地址、分支、证书和凭据权限"
        }
    }
}
