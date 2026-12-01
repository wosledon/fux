//! GitHub Copilot .github 配置导入接口。
use crate::server::SharedState;
use crate::server::auth::{AuthUser, require};
use crate::server::copilot;
use crate::server::error::ApiResult;
use actix_web::{HttpResponse, web};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportReq {
    project_id: String,
    cli_entry_id: Option<String>,
    overwrite: Option<bool>,
}

async fn list(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
) -> ApiResult<HttpResponse> {
    let ws_id = path.into_inner();
    require(&state.db, &ws_id, &user.id, "member").await?;
    Ok(HttpResponse::Ok().json(copilot::list_instructions(&state, &ws_id).await?))
}

async fn import(
    state: SharedState,
    user: AuthUser,
    path: web::Path<String>,
    body: web::Json<ImportReq>,
) -> ApiResult<HttpResponse> {
    let ws_id = path.into_inner();
    require(&state.db, &ws_id, &user.id, "admin").await?;
    let summary = copilot::import_from_project(
        &state,
        &ws_id,
        &body.project_id,
        body.cli_entry_id.as_deref(),
        body.overwrite.unwrap_or(false),
    )
    .await?;
    Ok(HttpResponse::Ok().json(summary))
}

pub fn routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/workspaces/{id}/copilot/instructions", web::get().to(list))
        .route("/workspaces/{id}/copilot/import", web::post().to(import));
}
