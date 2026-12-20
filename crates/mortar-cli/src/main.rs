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
        Some("import") | Some("export") => {
            use mortar_engine::interchange::*;
            use std::io::Read;
            let format = a
                .get(2)
                .ok_or("Choose srt, vtt, otio, fcpxml or edl")?
                .as_str();
            let mut input = String::new();
            io::stdin().read_to_string(&mut input)?;
            if a[1] == "import" {
                let fps = a
                    .get(3)
                    .map(|v| v.parse::<f64>())
                    .transpose()?
                    .unwrap_or(30.);
                let p = match format {
                    "srt" | "vtt" => read_captions(&input, fps)?,
                    "otio" => read_otio(&serde_json::from_str(&input)?, fps)?,
                    _ => return Err("Unknown interchange format".into()),
                };
                println!("{}", serde_json::to_string(&p)?)
            } else {
                let p = serde_json::from_str(&input)?;
                match format {
                    "srt" | "vtt" => print!("{}", captions(&p, format == "vtt")?),
                    "fcpxml" => print!("{}", fcpxml(&p, |a| a.name.clone())?),
                    "edl" => print!("{}", edl(&p)?),
                    "otio" => println!("{}", otio(&p)?),
                    _ => return Err("Unknown interchange format".into()),
                }
            }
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
            if let Some(i) = a.iter().position(|v| v == "--library") {
                s.library = Some(
                    std::path::Path::new(a.get(i + 1).ok_or("Expected library directory")?)
                        .canonicalize()?,
                );
            }
            if let Some(path) = a
                .iter()
                .position(|v| v == "--project")
                .and_then(|i| a.get(i + 1))
            {
                s.open(path)?;
            }
            if a.iter().skip(2).any(|v| v == "--http") {
                mcp::http::serve(s)?;
                return Ok(());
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
                let res = s.reply(&req);
                println!("{res}")
            }
        }
        _ => return Err("Use commands, exec ID JSON < project.json or mcp".into()),
    }
    Ok(())
}
