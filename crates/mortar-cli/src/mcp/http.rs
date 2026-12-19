//! One ephemeral local endpoint per in-memory editor. The launcher reads
//! its capability from the private temporary file, never a command line.
use super::Server;
use serde_json::{json, Value};
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    time::{Duration, Instant},
};
const HEADER: usize = 16384;
const MAX: usize = 8 << 20;
struct Endpoint {
    host: String,
    auth: String,
    server: Server,
}
fn token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other("Randomness unavailable"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
pub fn serve(server: Server) -> io::Result<()> {
    let key = token()?;
    #[cfg(windows)]
    let directory = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .ok_or_else(|| io::Error::other("Missing user data directory"))?;
    #[cfg(not(windows))]
    let directory = std::env::temp_dir();
    let mut secret = tempfile::Builder::new()
        .prefix(".mortar-session-")
        .tempfile_in(directory)?;
    secret.write_all(key.as_bytes())?;
    secret.flush()?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let host = listener.local_addr()?.to_string();
    eprintln!(
        "http://{host}/mcp (bearer file {})",
        secret.path().display()
    );
    let mut endpoint = Endpoint {
        host,
        auth: format!("Bearer {key}"),
        server,
    };
    for stream in listener.incoming() {
        let mut stream = stream?;
        let _ = endpoint.handle(&mut stream);
    }
    Ok(())
}
impl Endpoint {
    fn handle(&mut self, stream: &mut TcpStream) -> io::Result<()> {
        let deadline = Instant::now() + Duration::from_secs(5);
        stream.set_write_timeout(Some(Duration::from_secs(5)))?;
        let mut data = Vec::with_capacity(2048);
        let mut buf = [0; 8192];
        let (status, body) = loop {
            stream.set_read_timeout(Some(deadline.saturating_duration_since(Instant::now())))?;
            let n = stream.read(&mut buf)?;
            if n == 0 {
                return Ok(());
            }
            data.extend_from_slice(&buf[..n]);
            if let Some(res) = self.respond(&data) {
                break res;
            }
        };
        let extra = match status {
            401 => "WWW-Authenticate: Bearer\r\n",
            405 => "Allow: POST\r\n",
            _ => "",
        };
        write!(stream,"HTTP/1.1 {status} {}\r\n{extra}Content-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",match status{200=>"OK",202=>"Accepted",401=>"Unauthorized",403=>"Forbidden",404=>"Not Found",405=>"Method Not Allowed",413=>"Payload Too Large",415=>"Unsupported Media Type",_=>"Bad Request"},body.len())
    }
    fn respond(&mut self, data: &[u8]) -> Option<(u16, String)> {
        let reject = |code| Some((code, String::new()));
        if data.len() > HEADER + MAX {
            return reject(413);
        }
        let mut headers = [httparse::EMPTY_HEADER; 48];
        let mut req = httparse::Request::new(&mut headers);
        let offset = match req.parse(data) {
            Ok(httparse::Status::Complete(n)) if n <= HEADER => n,
            Ok(httparse::Status::Partial) if data.len() < HEADER => return None,
            _ => return reject(400),
        };
        let mut fields = std::collections::HashMap::new();
        for header in req.headers.iter() {
            let Ok(value) = std::str::from_utf8(header.value) else {
                return reject(400);
            };
            if fields
                .insert(header.name.to_ascii_lowercase(), value)
                .is_some()
            {
                return reject(400);
            }
        }
        let field = |name: &str| fields.get(name).copied().unwrap_or_default();
        if field("host") != self.host
            || fields.contains_key("origin") && field("origin") != format!("http://{}", self.host)
        {
            return reject(403);
        }
        if field("authorization") != self.auth {
            return reject(401);
        }
        if req.path != Some("/mcp") {
            return reject(404);
        }
        if req.method != Some("POST") {
            return reject(405);
        }
        if fields.contains_key("transfer-encoding")
            || !matches!(
                field("mcp-protocol-version"),
                "" | "2025-03-26" | "2025-06-18" | "2025-11-25"
            )
        {
            return reject(400);
        }
        if !field("content-type")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("application/json")
        {
            return reject(415);
        }
        let Ok(n) = field("content-length").parse::<usize>() else {
            return reject(400);
        };
        if n > MAX {
            return reject(413);
        }
        let body = &data[offset..];
        if body.len() < n {
            return None;
        }
        if body.len() != n {
            return reject(400);
        }
        let error = |code, msg: &str| {
            Some((
                400,
                json!({"jsonrpc":"2.0","id":null,"error":{"code":code,"message":msg}}).to_string(),
            ))
        };
        let Ok(r) = serde_json::from_slice::<Value>(body) else {
            return error(-32700, "Parse error");
        };
        if r["jsonrpc"] != "2.0" {
            return error(-32600, "Invalid request");
        }
        if r.get("id").is_none() && r["method"].is_string()
            || r.get("result").is_some()
            || r.get("error").is_some()
        {
            return reject(202);
        }
        if !r["method"].is_string() || !(r["id"].is_number() || r["id"].is_string()) {
            return error(-32600, "Invalid request");
        }
        Some((200, self.server.reply(&r).to_string()))
    }
}
#[test]
fn loopback_only() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    assert_eq!(addr.ip(), Ipv4Addr::LOCALHOST);
    let key = token().unwrap();
    assert!(key != token().unwrap());
    let mut endpoint = Endpoint {
        host: addr.to_string(),
        auth: format!("Bearer {key}"),
        server: Server::default(),
    };
    for (auth, origin, body, expected) in [
        ("", "", "{}", 401),
        ("wrong", "", "{}", 401),
        (&key[..], "Origin: https://other.invalid\r\n", "{}", 403),
        (
            &key,
            "",
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#,
            200,
        ),
        (
            &key,
            "",
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            202,
        ),
        (
            &key,
            "",
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
            200,
        ),
    ] {
        let mut client = TcpStream::connect(addr).unwrap();
        let (mut socket, _) = listener.accept().unwrap();
        write!(client,"POST /mcp HTTP/1.1\r\nHost: {addr}\r\n{origin}Authorization: Bearer {auth}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
        endpoint.handle(&mut socket).unwrap();
        drop(socket);
        let mut reply = String::new();
        client.read_to_string(&mut reply).unwrap();
        assert!(reply.starts_with(&format!("HTTP/1.1 {expected} ")));
        if expected == 200 {
            assert!(reply.contains("\"result\""))
        }
        assert!(!reply.contains(&key));
    }
}
