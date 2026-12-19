use mortar_engine::{registry, Session};
use serde_json::{json, Value};
use std::io::{self, BufRead};
mod mcp;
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
            let mut s = mcp::Server::default();
            if let Some(path) = a
                .iter()
                .position(|v| v == "--project")
                .and_then(|i| a.get(i + 1))
            {
                s.open(path)?;
            }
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
                match s.call(&req) {
                    Ok(v) => res["result"] = v,
                    Err(e) if req["method"] == "tools/call" => {
                        res["result"] = json!({"isError":true,"content":[{"type":"text","text":e}]})
                    }
                    Err(e) => {
                        res["error"] =
                            json!({"code":if e=="Unknown method"{-32601}else{-32602},"message":e})
                    }
                }
                println!("{res}")
            }
        }
        _ => return Err("Use commands, exec ID JSON < project.json or mcp".into()),
    }
    Ok(())
}
