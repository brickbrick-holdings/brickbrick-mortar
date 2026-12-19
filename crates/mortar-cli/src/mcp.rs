pub mod http;
use super::*;
use mortar_context::editorial::{compound, diff, outline, report};
use mortar_engine::model::Project;
use std::{collections::VecDeque, sync::Arc};
#[derive(Default)]
pub struct Server {
    pub library: Option<std::path::PathBuf>,
    current: Option<Session>,
    revision: u64,
    history: VecDeque<(u64, Arc<Project>)>,
}
fn tools() -> Value {
    let mut list = registry().as_array().unwrap().clone();
    for (name, description) in mortar_context::macros::SKILLS {
        list.push(json!({"name":name,"description":description,"inputSchema":mortar_context::macros::schema()}))
    }
    let empty = json!({"type":"object","properties":{},"additionalProperties":false});
    for (name, desc, schema) in [
        (
            "context.outline",
            "Current cut, nearby shots, beats and energy",
            json!({"type":"object","properties":{"selected":{"type":"string"},"frame":{"type":"integer","minimum":0}}}),
        ),
        (
            "critique.sequence_report",
            "Check cuts, flash frames, captions and audio",
            empty.clone(),
        ),
        (
            "macro.direct",
            "Prepare a reversible pacing, zoom, duck or match-cut edit",
            json!({"type":"object","properties":{"prompt":{"type":"string","minLength":1},"ids":{"type":"array","items":{"type":"string"}}},"required":["prompt"]}),
        ),
        (
            "context.diff",
            "Compact differences from a retained revision",
            json!({"type":"object","required":["from"],"properties":{"from":{"type":"integer","minimum":0}}}),
        ),
    ] {
        list.push(json!({"name":name,"description":desc,"inputSchema":schema}))
    }
    json!({"tools":list})
}
impl Server {
    pub fn open(&mut self, path: &str) -> Result<(), String> {
        let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        self.current = Some(Session::new(
            serde_json::from_reader(file).map_err(|e| e.to_string())?,
        )?);
        Ok(())
    }
    fn project(&self) -> Result<&Project, String> {
        self.current
            .as_ref()
            .map(|s| &*s.project)
            .ok_or_else(|| "Open a .mortar document or use timeline.replace".to_owned())
    }
    fn delta(&self, from: u64) -> Result<Value, String> {
        let p = self.project()?;
        let before = if from == self.revision {
            p
        } else {
            self.history
                .iter()
                .find(|v| v.0 == from)
                .map(|v| v.1.as_ref())
                .ok_or("Revision unavailable. Refresh the outline.")?
        };
        Ok(json!({"from":from,"revision":self.revision,"diff":diff(before,p)}))
    }
    fn resource(&self, uri: &str) -> Result<Value, String> {
        let p = self.project()?;
        if uri == "mortar://project/outline" {
            return Ok(json!({"revision":self.revision,"outline":outline(p,"",0)}));
        }
        if let Some(raw) = uri.strip_prefix("mortar://project/diff/") {
            return self.delta(raw.parse().map_err(|_| "Expected revision number")?);
        }
        if let Some(id) = uri
            .strip_prefix("mortar://asset/")
            .and_then(|s| s.strip_suffix("/analysis"))
        {
            let asset = p
                .assets
                .iter()
                .find(|a| a.id == id)
                .ok_or("Unknown asset")?;
            return Ok(
                json!({"id":id,"duration":asset.duration_sec,"shots":p.shot_index.as_ref().and_then(|v|v.get(id)),"rms":asset.rms}),
            );
        }
        Err("Unknown resource".into())
    }
    fn run(&mut self, id: &str, args: &Value) -> Result<Value, String> {
        match id {
            "context.outline" => {
                return Ok(
                    json!({"revision":self.revision,"outline":outline(self.project()?,args["selected"].as_str().unwrap_or(""),args["frame"].as_i64().unwrap_or_default().clamp(0,648000))}),
                )
            }
            "context.diff" => return self.delta(args["from"].as_u64().ok_or("Expected from")?),
            "critique.sequence_report" => return Ok(report(self.project()?)),
            _ => {}
        }
        let (cmd, params) = if mortar_context::macros::SKILLS.iter().any(|s| s.0 == id) {
            let result = mortar_context::macros::run(
                self.project()?.clone(),
                id,
                args,
                self.library.as_deref(),
            )?;
            ("timeline.replace", json!({"project":result["project"]}))
        } else if id == "macro.direct" {
            let ids = if args["ids"].is_null() {
                Vec::<String>::new()
            } else {
                serde_json::from_value(args["ids"].clone()).map_err(|e| e.to_string())?
            };
            let result = compound(
                self.project()?.clone(),
                &ids,
                args["prompt"].as_str().ok_or("Missing prompt")?,
                1.,
                1,
            )?;
            ("timeline.replace", json!({"project":result["project"]}))
        } else {
            (id, args.clone())
        };
        let previous = self.current.as_ref().map(|s| s.project.clone());
        if let Some(session) = &mut self.current {
            session.execute(cmd, params)?;
        } else {
            if cmd != "timeline.replace" {
                return Err("Use timeline.replace first".into());
            }
            self.current = Some(Session::new(
                serde_json::from_value(params["project"].clone()).map_err(|e| e.to_string())?,
            )?)
        }
        let change = if let Some(before) = previous {
            let v = diff(&before, self.project()?);
            self.history.push_back((self.revision, before));
            if self.history.len() > 16 {
                self.history.pop_front();
            }
            v
        } else {
            json!({"opened":true})
        };
        self.revision += 1;
        let issues = report(self.project()?);
        Ok(
            json!({"revision":self.revision,"summary":format!("{id} applied in memory"),"diff":change,"lintSummary":{"count":issues["count"]}}),
        )
    }
    pub fn call(&mut self, req: &Value) -> Result<Value, String> {
        let q = &req["params"];
        match req["method"].as_str().unwrap_or_default() {
            "initialize" => {
                let requested = q["protocolVersion"].as_str().unwrap_or_default();
                let version = match requested {
                    "2025-03-26" | "2025-06-18" | "2025-11-25" => requested,
                    _ => "2025-11-25",
                };
                Ok(
                    json!({"protocolVersion":version,"capabilities":{"tools":{},"resources":{}},"serverInfo":{"name":"mortar","version":env!("CARGO_PKG_VERSION")}}),
                )
            }
            "ping" => Ok(json!({})),
            "tools/list" => Ok(tools()),
            "resources/list" => Ok(
                json!({"resources":[{"name":"Timeline outline","uri":"mortar://project/outline","mimeType":"application/json"}]}),
            ),
            "resources/templates/list" => Ok(
                json!({"resourceTemplates":[{"name":"Timeline changes","uriTemplate":"mortar://project/diff/{fromRev}"},{"name":"Asset analysis","uriTemplate":"mortar://asset/{id}/analysis"}]}),
            ),
            "resources/read" => {
                let uri = q["uri"].as_str().ok_or("Missing URI")?;
                let data = self.resource(uri)?;
                Ok(
                    json!({"contents":[{"uri":uri,"mimeType":"application/json","text":data.to_string()}]}),
                )
            }
            "tools/call" => {
                let data = self.run(
                    q["name"].as_str().ok_or("Missing tool name")?,
                    &q["arguments"],
                )?;
                Ok(
                    json!({"content":[{"type":"text","text":data.to_string()}],"structuredContent":data}),
                )
            }
            _ => Err("Unknown method".into()),
        }
    }
}

impl Server {
    pub fn reply(&mut self, req: &Value) -> Value {
        let mut res = json!({"jsonrpc":"2.0","id":req["id"]});
        match self.call(req) {
            Ok(v) => res["result"] = v,
            Err(e) if req["method"] == "tools/call" => {
                res["result"] = json!({"isError":true,"content":[{"type":"text","text":e}]})
            }
            Err(e) => {
                res["error"] =
                    json!({"code":if e=="Unknown method"{-32601}else{-32602},"message":e})
            }
        }
        res
    }
}
