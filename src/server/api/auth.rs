use crate::server::SharedState;
use crate::server::auth::{AuthUser, hash_password, issue_token, verify_password};
use crate::server::error::{ApiError, ApiResult};
use crate::server::models::User;
use actix_web::cookie::{Cookie, SameSite, time::Duration};
use actix_web::{HttpRequest, HttpResponse, web};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterReq {
    username: String,
    password: String,
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct LoginReq {
    username: String,
    password: String,
}

#[derive(Clone)]
struct FeishuConfig {
    app_id: String,
    app_secret: String,
    redirect_uri: String,
}

#[derive(Deserialize)]
struct ConfigFile {
    #[serde(default)]
    feishu: Option<FeishuFileConfig>,
}

#[derive(Deserialize)]
struct FeishuFileConfig {
    app_id: String,
    app_secret: String,
}

#[derive(Deserialize)]
struct FeishuTokenResponse {
    code: i64,
    access_token: Option<String>,
}

#[derive(Deserialize)]
struct FeishuUserResponse {
    code: i64,
    data: Option<FeishuUser>,
}

#[derive(Deserialize)]
struct FeishuUser {
    open_id: String,
    name: Option<String>,
    avatar_url: Option<String>,
}

fn request_base_url(req: &HttpRequest) -> String {
    let info = req.connection_info();
    format!("{}://{}", info.scheme(), info.host())
}

fn load_feishu_file_config() -> Option<FeishuFileConfig> {
    let path = std::env::var("FUX_CONFIG_FILE").unwrap_or_else(|_| "fux.toml".into());
    let text = std::fs::read_to_string(path).ok()?;
    toml::from_str::<ConfigFile>(&text).ok()?.feishu
}

fn feishu_config(req: &HttpRequest) -> Option<FeishuConfig> {
    let file = load_feishu_file_config();
    let app_id = std::env::var("FUX_FEISHU_APP_ID")
        .ok()
        .or(file.as_ref().map(|config| config.app_id.clone()))?;
    let app_secret = std::env::var("FUX_FEISHU_APP_SECRET")
        .ok()
        .or(file.as_ref().map(|config| config.app_secret.clone()))?;
    let redirect_uri = format!(
        "{}/api/v1/auth/feishu/callback",
        request_base_url(req).trim_end_matches('/')
    );
    Some(FeishuConfig {
        app_id,
        app_secret,
        redirect_uri,
    })
}

fn safe_next(value: Option<&String>) -> String {
    value
        .filter(|path| path.starts_with('/') && !path.starts_with("//"))
        .cloned()
        .unwrap_or_else(|| "/".into())
}

fn request_cookie(req: &HttpRequest, name: &str) -> Option<String> {
    req.cookies()
        .ok()?
        .iter()
        .find(|cookie| cookie.name() == name)
        .map(|cookie| cookie.value().to_string())
}

fn parse_url(value: &str) -> ApiResult<reqwest::Url> {
    reqwest::Url::parse(value).map_err(|error| ApiError::bad_request(format!("URL 无效: {error}")))
}

fn feishu_error_redirect(req: &HttpRequest, message: &str) -> HttpResponse {
    let mut url = reqwest::Url::parse(&format!(
        "{}/login",
        request_base_url(req).trim_end_matches('/')
    ))
    .unwrap_or_else(|_| reqwest::Url::parse("http://localhost/login").unwrap());
    url.query_pairs_mut().append_pair("feishu_error", message);
    HttpResponse::Found()
        .append_header(("Location", url.as_str()))
        .finish()
}

async fn register(state: SharedState, body: web::Json<RegisterReq>) -> ApiResult<HttpResponse> {
    let username = body.username.trim().to_lowercase();
    if username.len() < 3 || username.len() > 32 {
        return Err(ApiError::bad_request("用户名需 3-32 个字符"));
    }
    if body.password.len() < 8 {
        return Err(ApiError::bad_request("密码至少 8 位"));
    }
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
        .bind(&username)
        .fetch_optional(&state.db)
        .await?;
    if exists.is_some() {
        return Err(ApiError::conflict("用户名已存在"));
    }
    let id = crate::new_id();
    let hash = hash_password(&body.password)?;
    let display = body
        .display_name
        .clone()
        .unwrap_or_else(|| username.clone());
    sqlx::query("INSERT INTO users (id, username, password_hash, display_name) VALUES (?,?,?,?)")
        .bind(&id)
        .bind(&username)
        .bind(&hash)
        .bind(&display)
        .execute(&state.db)
        .await?;
    let user = sqlx::query_as::<_, User>("SELECT * FROM users WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    let token = issue_token(&state.jwt_secret, &id, &username)?;
    Ok(HttpResponse::Ok().json(json!({ "token": token, "user": user })))
}

async fn login(state: SharedState, body: web::Json<LoginReq>) -> ApiResult<HttpResponse> {
    let username = body.username.trim().to_lowercase();
    let user = sqlx::query_as::<_, User>("SELECT * FROM users WHERE username = ?")
        .bind(&username)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::unauthorized("用户名或密码错误"))?;
    if !verify_password(&body.password, &user.password_hash) {
        return Err(ApiError::unauthorized("用户名或密码错误"));
    }
    let token = issue_token(&state.jwt_secret, &user.id, &user.username)?;
    Ok(HttpResponse::Ok().json(json!({ "token": token, "user": user })))
}

async fn me(state: SharedState, user: AuthUser) -> ApiResult<HttpResponse> {
    let u = sqlx::query_as::<_, User>("SELECT * FROM users WHERE id = ?")
        .bind(&user.id)
        .fetch_one(&state.db)
        .await?;
    Ok(HttpResponse::Ok().json(u))
}

async fn upsert_feishu_user(
    db: &sqlx::SqlitePool,
    open_id: &str,
    name: Option<String>,
    avatar_url: Option<String>,
) -> ApiResult<User> {
    if let Some(mut user) =
        sqlx::query_as::<_, User>("SELECT * FROM users WHERE feishu_open_id = ?")
            .bind(open_id)
            .fetch_optional(db)
            .await?
    {
        let display = name
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| user.display_name.clone());
        let avatar = avatar_url.or(user.avatar_url.clone());
        sqlx::query("UPDATE users SET display_name = ?, avatar_url = ? WHERE id = ?")
            .bind(&display)
            .bind(&avatar)
            .bind(&user.id)
            .execute(db)
            .await?;
        user.display_name = display;
        user.avatar_url = avatar;
        return Ok(user);
    }

    let base_username = format!("feishu_{open_id}");
    let mut username = base_username.clone();
    let mut suffix = 1;
    while sqlx::query_scalar::<_, String>("SELECT id FROM users WHERE username = ?")
        .bind(&username)
        .fetch_optional(db)
        .await?
        .is_some()
    {
        username = format!("{base_username}_{suffix}");
        suffix += 1;
    }
    let id = crate::new_id();
    let display = name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "飞书用户".into());
    sqlx::query(
        "INSERT INTO users (id, username, password_hash, display_name, avatar_url, feishu_open_id)
         VALUES (?,?,?,?,?,?)",
    )
    .bind(&id)
    .bind(&username)
    .bind("")
    .bind(&display)
    .bind(&avatar_url)
    .bind(open_id)
    .execute(db)
    .await?;
    Ok(
        sqlx::query_as::<_, User>("SELECT * FROM users WHERE id = ?")
            .bind(id)
            .fetch_one(db)
            .await?,
    )
}

async fn feishu_config_endpoint(_state: SharedState, req: HttpRequest) -> HttpResponse {
    let config = feishu_config(&req);
    HttpResponse::Ok().json(json!({
        "enabled": config.is_some(),
        "callbackUrl": config
            .map(|config| config.redirect_uri)
            .unwrap_or_else(|| format!("{}/api/v1/auth/feishu/callback", request_base_url(&req))),
    }))
}

async fn feishu_login(
    _state: SharedState,
    req: HttpRequest,
    query: web::Query<HashMap<String, String>>,
) -> ApiResult<HttpResponse> {
    let config = feishu_config(&req).ok_or_else(|| {
        ApiError::new(
            actix_web::http::StatusCode::SERVICE_UNAVAILABLE,
            "飞书登录未配置",
        )
    })?;
    let nonce = hex::encode(rand::random::<[u8; 16]>());
    let next = safe_next(query.get("next"));
    let mut url = parse_url("https://open.feishu.cn/open-apis/authen/v1/authorize")?;
    url.query_pairs_mut()
        .append_pair("app_id", &config.app_id)
        .append_pair("redirect_uri", &config.redirect_uri)
        .append_pair("state", &nonce)
        .append_pair("scope", "contact:user.base:readonly");
    let secure = config.redirect_uri.starts_with("https://");
    Ok(HttpResponse::Found()
        .cookie(
            Cookie::build("fux_feishu_state", nonce.clone())
                .path("/")
                .http_only(true)
                .same_site(SameSite::Lax)
                .max_age(Duration::minutes(10))
                .secure(secure)
                .finish(),
        )
        .cookie(
            Cookie::build("fux_feishu_next", hex::encode(next.as_bytes()))
                .path("/")
                .http_only(true)
                .same_site(SameSite::Lax)
                .max_age(Duration::minutes(10))
                .secure(secure)
                .finish(),
        )
        .append_header(("Location", url.as_str()))
        .finish())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeishuExchangeReq {
    code: String,
}

async fn feishu_callback(
    state: SharedState,
    req: HttpRequest,
    query: web::Query<HashMap<String, String>>,
) -> ApiResult<HttpResponse> {
    let Some(config) = feishu_config(&req) else {
        return Ok(feishu_error_redirect(&req, "飞书登录未配置"));
    };
    let expected = request_cookie(&req, "fux_feishu_state");
    if expected.as_deref() != query.get("state").map(String::as_str) {
        return Ok(feishu_error_redirect(&req, "授权状态校验失败，请重试"));
    }
    let Some(code) = query.get("code").filter(|code| !code.is_empty()) else {
        return Ok(feishu_error_redirect(&req, "飞书授权缺少授权码"));
    };
    let next = request_cookie(&req, "fux_feishu_next")
        .and_then(|value| hex::decode(value).ok())
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .map(|value| safe_next(Some(&value)))
        .unwrap_or_else(|| "/".into());

    let client = reqwest::Client::new();
    let token_response = client
        .post("https://open.feishu.cn/open-apis/oauth/v2/token")
        .json(&json!({
            "grant_type": "authorization_code",
            "client_id": config.app_id,
            "client_secret": config.app_secret,
            "code": code,
            "redirect_uri": config.redirect_uri,
        }))
        .send()
        .await?;
    if !token_response.status().is_success() {
        return Ok(feishu_error_redirect(&req, "飞书授权失败，请重试"));
    }
    let token: FeishuTokenResponse = token_response.json().await?;
    if token.code != 0 {
        return Ok(feishu_error_redirect(&req, "飞书授权失败，请重试"));
    }
    let Some(access_token) = token.access_token.filter(|token| !token.is_empty()) else {
        return Ok(feishu_error_redirect(&req, "飞书授权未返回访问令牌"));
    };
    let user_response = client
        .get("https://open.feishu.cn/open-apis/authen/v1/user_info")
        .bearer_auth(access_token)
        .send()
        .await?;
    if !user_response.status().is_success() {
        return Ok(feishu_error_redirect(&req, "无法读取飞书用户信息"));
    }
    let user_info: FeishuUserResponse = user_response.json().await?;
    if user_info.code != 0 {
        return Ok(feishu_error_redirect(&req, "无法读取飞书用户信息"));
    }
    let Some(feishu_user) = user_info.data else {
        return Ok(feishu_error_redirect(&req, "飞书用户信息为空"));
    };
    let user = upsert_feishu_user(
        &state.db,
        &feishu_user.open_id,
        feishu_user.name,
        feishu_user.avatar_url,
    )
    .await?;
    sqlx::query("DELETE FROM auth_codes WHERE expires_at <= ?")
        .bind(crate::now())
        .execute(&state.db)
        .await?;
    let login_code = hex::encode(rand::random::<[u8; 24]>());
    let expires = (chrono::Utc::now() + chrono::Duration::minutes(5))
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string();
    sqlx::query("INSERT INTO auth_codes (code, user_id, expires_at) VALUES (?,?,?)")
        .bind(&login_code)
        .bind(&user.id)
        .bind(&expires)
        .execute(&state.db)
        .await?;

    let frontend_base = config
        .redirect_uri
        .strip_suffix("/api/v1/auth/feishu/callback")
        .map(str::to_string)
        .unwrap_or_else(|| request_base_url(&req));
    let mut url = parse_url(&format!("{}/login", frontend_base.trim_end_matches('/')))?;
    url.query_pairs_mut()
        .append_pair("feishu_code", &login_code)
        .append_pair("next", &next);
    Ok(HttpResponse::Found()
        .cookie(
            Cookie::build("fux_feishu_state", "")
                .path("/")
                .max_age(Duration::seconds(0))
                .finish(),
        )
        .cookie(
            Cookie::build("fux_feishu_next", "")
                .path("/")
                .max_age(Duration::seconds(0))
                .finish(),
        )
        .append_header(("Location", url.as_str()))
        .finish())
}

async fn feishu_exchange(
    state: SharedState,
    body: web::Json<FeishuExchangeReq>,
) -> ApiResult<HttpResponse> {
    let mut tx = state.db.begin().await?;
    let user_id: Option<String> =
        sqlx::query_scalar("SELECT user_id FROM auth_codes WHERE code = ? AND expires_at > ?")
            .bind(&body.code)
            .bind(crate::now())
            .fetch_optional(&mut *tx)
            .await?;
    let Some(user_id) = user_id else {
        return Err(ApiError::unauthorized("登录码无效或已过期"));
    };
    sqlx::query("DELETE FROM auth_codes WHERE code = ?")
        .bind(&body.code)
        .execute(&mut *tx)
        .await?;
    let user = sqlx::query_as::<_, User>("SELECT * FROM users WHERE id = ?")
        .bind(&user_id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    let token = issue_token(&state.jwt_secret, &user.id, &user.username)?;
    Ok(HttpResponse::Ok().json(json!({ "token": token, "user": user })))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/auth/register", web::post().to(register))
        .route("/auth/login", web::post().to(login))
        .route("/auth/feishu/config", web::get().to(feishu_config_endpoint))
        .route("/auth/feishu/login", web::get().to(feishu_login))
        .route("/auth/feishu/callback", web::get().to(feishu_callback))
        .route("/auth/feishu/exchange", web::post().to(feishu_exchange))
        .route("/me", web::get().to(me));
}
