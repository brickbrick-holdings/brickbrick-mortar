use wasm_bindgen::prelude::*;
#[wasm_bindgen]
pub fn commands() -> String {
    mortar_engine::registry().to_string()
}
#[wasm_bindgen]
pub fn execute(project: &str, id: &str, params: &str) -> Result<String, String> {
    let mut s =
        mortar_engine::Session::new(serde_json::from_str(project).map_err(|e| e.to_string())?)?;
    serde_json::to_string(&s.execute(id, serde_json::from_str(params).map_err(|e| e.to_string())?)?)
        .map_err(|e| e.to_string())
}
