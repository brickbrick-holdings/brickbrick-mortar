use crate::media::{atomic, msg, Studio, R};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB},
};
#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub provider: String,
    pub model: String,
    pub local_url: String,
    pub speech: String,
    pub vision_model: String,
    pub keys: BTreeMap<String, String>,
}
fn protect(bytes: &[u8], encrypt: bool) -> R<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // DPAPI owns the output buffer until LocalFree. The operation is scoped to the current Windows user.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(&input, null(), null(), null(), null(), 1, &mut out)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), 1, &mut out)
        };
        if ok == 0 {
            return Err(msg(std::io::Error::last_os_error()));
        }
        let value = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(value)
    }
}
impl Settings {
    pub fn load(dir: &Path) -> R<Self> {
        let path = dir.join("providers.bin");
        if !path.exists() {
            return Ok(Self {
                provider: "builtin".into(),
                model: "".into(),
                local_url: "http://127.0.0.1:1234/v1".into(),
                speech: "whisper".into(),
                vision_model: "gemini-2.5-flash".into(),
                keys: BTreeMap::new(),
            });
        }
        serde_json::from_slice(&protect(&std::fs::read(path).map_err(msg)?, false)?).map_err(msg)
    }
    pub fn public(&self) -> Value {
        json!({"provider":self.provider,"model":self.model,"localUrl":self.local_url,"speech":self.speech,"visionModel":self.vision_model,"configured":self.keys.keys().collect::<Vec<_>>()})
    }
    pub fn save(mut self, st: &Studio) -> R<Value> {
        if ![
            "builtin",
            "openai",
            "anthropic",
            "deepseek",
            "openrouter",
            "local",
        ]
        .contains(&self.provider.as_str())
            || !["whisper", "deepgram"].contains(&self.speech.as_str())
        {
            return Err("Unknown provider".into());
        }
        let u = reqwest::Url::parse(&self.local_url).map_err(msg)?;
        if !["http", "https"].contains(&u.scheme())
            || !matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
            || !u.username().is_empty()
            || u.password().is_some()
        {
            return Err("Use a loopback local endpoint".into());
        }
        let mut keys = Self::load(&st.root)?.keys;
        for (k, v) in self.keys {
            if ![
                "openai",
                "anthropic",
                "deepseek",
                "openrouter",
                "local",
                "gemini",
                "deepgram",
            ]
            .contains(&k.as_str())
            {
                return Err("Unknown key name".into());
            }
            if v.is_empty() {
                keys.remove(&k);
            } else {
                keys.insert(k, v);
            }
        }
        self.keys = keys;
        atomic(
            &st.root.join("providers.bin"),
            &protect(&serde_json::to_vec(&self).map_err(msg)?, true)?,
        )?;
        Ok(self.public())
    }
    fn key(&self, p: &str) -> R<&str> {
        self.keys
            .get(p)
            .map(String::as_str)
            .ok_or_else(|| format!("Add your {p} key in Settings"))
    }
}
fn client() -> R<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(150))
        .build()
        .map_err(msg)
}
async fn response(req: reqwest::RequestBuilder) -> R<Value> {
    let r = req
        .send()
        .await
        .map_err(|_| "Provider connection failed".to_string())?;
    if !r.status().is_success() {
        return Err(format!(
            "Provider returned {}. Check the model and key.",
            r.status()
        ));
    }
    r.json().await.map_err(msg)
}
pub async fn reason(s: Settings, message: String, context: Value) -> R<Value> {
    let system="Return only a JSON array of editing operations. Allowed objects: {op:'marker',frame:number,label:string}, {op:'title',frame:number,text:string}, {op:'split',id:string,frame:number}, {op:'delete',id:string}, {op:'aspect',aspect:'16:9'|'9:16'|'1:1'}, {op:'gain',id:string,db:number}. Frames are absolute sequence frames. Use supplied clip IDs and honor the selection. Do not invent transcript or visual evidence.";
    let payload = json!({"request":message,"timeline":context}).to_string();
    let agent = client()?;
    let text = if s.provider == "anthropic" {
        let v=response(agent.post("https://api.anthropic.com/v1/messages").header("x-api-key",s.key("anthropic")?).header("anthropic-version","2023-06-01").json(&json!({"model":s.model,"max_tokens":2000,"system":system,"messages":[{"role":"user","content":payload}]}))).await?;
        v["content"][0]["text"].as_str().unwrap_or("").to_string()
    } else {
        let base = match s.provider.as_str() {
            "local" => s.local_url.as_str(),
            "openai" => "https://api.openai.com/v1",
            "openrouter" => "https://openrouter.ai/api/v1",
            "deepseek" => "https://api.deepseek.com",
            _ => return Err("Choose a reasoning provider in Settings for this request".into()),
        };
        let mut req = agent.post(format!("{}/chat/completions", base.trim_end_matches('/')));
        if s.provider != "local" || s.keys.contains_key("local") {
            req = req.bearer_auth(s.key(&s.provider)?)
        }
        let v=response(req.json(&json!({"model":s.model,"messages":[{"role":"system","content":system},{"role":"user","content":payload}]}))).await?;
        v["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("")
            .to_string()
    };
    serde_json::from_str(
        text.trim()
            .trim_start_matches("```json")
            .trim_start_matches("```")
            .trim_end_matches("```")
            .trim(),
    )
    .map_err(|_| "Provider did not return valid edit operations".into())
}
pub async fn speech(s: &Settings, data: Vec<u8>, mime: &str) -> R<Value> {
    let agent = client()?;
    if s.speech == "deepgram" {
        let v = response(
            agent
                .post("https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true")
                .header("authorization", format!("Token {}", s.key("deepgram")?))
                .header("content-type", mime)
                .body(data),
        )
        .await?;
        Ok(v["results"]["channels"][0]["alternatives"][0]["words"].clone())
    } else {
        let part = reqwest::multipart::Part::bytes(data)
            .file_name(if mime == "audio/wav" {
                "speech.wav"
            } else {
                "command.webm"
            })
            .mime_str(mime)
            .map_err(msg)?;
        let body = reqwest::multipart::Form::new()
            .part("file", part)
            .text("model", "whisper-1")
            .text("response_format", "verbose_json")
            .text("timestamp_granularities[]", "word");
        let v = response(
            agent
                .post("https://api.openai.com/v1/audio/transcriptions")
                .bearer_auth(s.key("openai")?)
                .multipart(body),
        )
        .await?;
        Ok(v["words"].clone())
    }
}
pub async fn vision(s: &Settings, jpeg: Vec<u8>, question: &str) -> R<String> {
    use base64::Engine;
    if !s
        .vision_model
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    {
        return Err("Invalid vision model ID".into());
    }
    let v=response(client()?.post(format!("https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",s.vision_model)).header("x-goog-api-key",s.key("gemini")?).json(&json!({"contents":[{"parts":[{"text":question},{"inlineData":{"mimeType":"image/jpeg","data":base64::engine::general_purpose::STANDARD.encode(jpeg)}}]}]}))).await?;
    Ok(v["candidates"][0]["content"]["parts"][0]["text"]
        .as_str()
        .ok_or("No vision response")?
        .to_string())
}
