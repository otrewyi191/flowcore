use super::*;
use crate::store::{ChangeEvent, documents};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use serde_json::Value;
use tokio::{
    sync::broadcast,
    time::{Duration, interval},
};
use uuid::Uuid;

pub fn routes() -> Router<Store> {
    Router::new().route("/ws", get(upgrade)).route(
        "/nodes/{id}/sync",
        post(sync).layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
    )
}

#[derive(Deserialize)]
struct Update {
    update: String,
}
#[derive(Deserialize)]
struct Frame {
    seq: u64,
    id: String,
    update: String,
}

async fn sync(
    a: Access,
    State(db): State<Store>,
    Path(Target { id }): Path<Target>,
    Json(input): Json<Update>,
) -> Result<Json<Node>> {
    db.edit(a, Some(id.clone()), String::new(), move |scope| {
        documents::merge_update(scope, &id, &input.update)
    })
    .await
    .map(Json)
}

async fn upgrade(ws: WebSocketUpgrade, a: Access, State(db): State<Store>) -> Result<Response> {
    let auth = a.clone();
    let (owner, editable) = db
        .read(move |c| {
            let owner = auth.scope(c, false)?.owner;
            let editable = auth.token.is_none() || auth.share(c)?.editable;
            Ok((owner, editable))
        })
        .await?;
    Ok(ws
        .max_message_size(6 * 1024 * 1024)
        .max_frame_size(6 * 1024 * 1024)
        .on_upgrade(move |socket| session(socket, db, a, owner, editable)))
}
async fn send(ws: &mut WebSocket, value: Value) -> bool {
    ws.send(Message::Text(value.to_string().into()))
        .await
        .is_ok()
}
async fn session(mut ws: WebSocket, db: Store, access: Access, owner: String, editable: bool) {
    let source = Uuid::now_v7().to_string();
    let mut events = db.events.subscribe();
    let mut heartbeat = interval(Duration::from_secs(5));
    if !send(&mut ws, json!({"type":"ready"})).await {
        return;
    }
    loop {
        let result = tokio::select! {
            incoming=ws.recv()=>match incoming{
                Some(Ok(Message::Text(text)))=>{
                    let Ok(Frame{seq,id,update})=serde_json::from_str(&text) else{break};
                    match db.edit(access.clone(),Some(id.clone()),source.clone(),move|scope|documents::merge_update(scope,&id,&update)).await{
                        Ok(node)=>Ok(Some(json!({"type":"ack","seq":seq,"node":node}))),
                        Err(Error::Invalid(reason))=>Ok(Some(json!({"type":"error","seq":seq,"error":reason}))),
                        Err(Error::Forbidden|Error::Missing)=>Ok(Some(json!({"type":"error","seq":seq,"error":"无权编辑此节点"}))),
                        Err(e)=>Err(e)
                    }
                }
                Some(Ok(Message::Pong(_)|Message::Ping(_)))=>continue,
                _=>break,
            },
            _=heartbeat.tick()=>{
                let auth=access.clone();
                if ws.send(Message::Ping(Default::default())).await.is_err(){break;}
                db.read(move|c|{
                    auth.scope(c,false)?;
                    if auth.token.is_some() && auth.share(c)?.editable != editable {
                        return Err(Error::Forbidden);
                    }
                    Ok(None)
                }).await
            }
            event=events.recv()=>{
                let node=match event{
                    Ok(ChangeEvent{owner:target,source:from,node}) if owner==target && source!=from=>node,
                    Ok(_)=>continue,
                    Err(broadcast::error::RecvError::Lagged(_))=>None,
                    Err(_)=>break,
                };
                let auth=access.clone();
                db.read(move|c|{
                    let scope=auth.scope(c,false)?;
                    if auth.token.is_some() && auth.share(c)?.editable != editable {
                        return Err(Error::Forbidden);
                    }
                    match node{
                        Some(id)=>match nodes::get(&scope,&id){
                            Ok(n)=>Ok(Some(json!({"type":"node","node":n}))),
                            Err(Error::Forbidden|Error::Missing)=>Ok(None),
                            Err(e)=>Err(e),
                        },
                        None=>Ok(Some(json!({"type":"refresh"}))),
                    }
                }).await
            }
        };
        match result {
            Ok(Some(value)) => {
                if !send(&mut ws, value).await {
                    break;
                }
            }
            Ok(None) => {}
            Err(_) => {
                let _ = send(&mut ws, json!({"type":"reauth"})).await;
                break;
            }
        }
    }
    let _ = ws.send(Message::Close(None)).await;
}
