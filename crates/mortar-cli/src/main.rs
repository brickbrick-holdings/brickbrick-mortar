use mortar_engine::{registry, Session};
use serde_json::{json, Value};
use std::io::{self, BufRead};
fn rpc(req: &Value, s: &mut Option<Session>) -> Result<Value, String> {
    match req["method"].as_str().unwrap_or_default() {
        "initialize" => Ok(
            json!({"protocolVersion":req["params"]["protocolVersion"].as_str().unwrap_or("2025-03-26"),"capabilities":{"tools":{}},"serverInfo":{"name":"mortar","version":env!("CARGO_PKG_VERSION")}}),
        ),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools":registry()})),
        "tools/call" => {
            let id = req["params"]["name"].as_str().ok_or("Missing name")?;
            let args = req["params"]["arguments"].clone();
            let p = if let Some(session) = s {
                session.execute(id, args)?
            } else {
                if id != "timeline.replace" {
                    return Err("Open a timeline with timeline.replace first".into());
                }
                let session = Session::new(
                    serde_json::from_value(args["project"].clone()).map_err(|e| e.to_string())?,
                )?;
                let p = session.project.clone();
                *s = Some(session);
                p
            };
            Ok(
                json!({"content":[{"type":"text","text":serde_json::to_string(&p).map_err(|e|e.to_string())?}]}),
            )
        }
        _ => Err("Unknown method".into()),
    }
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let a: Vec<_> = std::env::args().collect();
    match a.get(1).map(String::as_str) {
        Some("movie") if a.len() == 6 => {
            let mut out = std::fs::File::create_new(&a[5])?;
            let n = mortar_codecs::movie::encode(
                io::stdin().lock(),
                &mut out,
                a[2].parse()?,
                a[3].parse()?,
                a[4].parse()?,
                mortar_codecs::Jpeg(92),
            )?;
            println!("{n} frames");
        }
        Some("commands") => println!("{}", registry()),
        Some("exec") => {
            let mut s = Session::new(serde_json::from_reader(io::stdin().lock())?)?;
            println!(
                "{}",
                serde_json::to_string(&s.execute(
                    a.get(2).ok_or("Command ID required")?,
                    serde_json::from_str(a.get(3).ok_or("JSON parameters required")?)?
                )?)?
            )
        }
        Some("mcp") => {
            let mut s = None;
            for line in io::stdin().lock().lines() {
                let Ok(req) = serde_json::from_str::<Value>(&line?) else {
                    println!(
                        "{}",
                        json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Invalid JSON"}})
                    );
                    continue;
                };
                if req.get("id").is_none() {
                    continue;
                }
                let mut res = json!({"jsonrpc":"2.0","id":req["id"]});
                match rpc(&req, &mut s) {
                    Ok(v) => res["result"] = v,
                    Err(e) => res["error"] = json!({"code":-32602,"message":e}),
                }
                println!("{res}")
            }
        }
        _ => return Err("Use commands, exec ID JSON < project.json or mcp".into()),
    }
    Ok(())
}
