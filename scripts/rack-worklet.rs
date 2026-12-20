#[path = "../crates/mortar-codecs/src/rack.rs"]
#[allow(dead_code)]
mod rack;
#[repr(C)]
#[derive(Default)]
pub struct Processor {
    settings: [f32; rack::N],
    rack: rack::Rack,
}
#[no_mangle]
pub fn create() -> *mut Processor {
    Box::into_raw(Box::default())
}
#[no_mangle]
pub fn samples() -> *mut f32 {
    Box::into_raw(Box::new([0f32; 256])).cast()
}
#[no_mangle]
pub fn configure(p: &mut Processor) {
    p.rack.configure(p.settings)
}
#[no_mangle]
pub fn render(p: &mut Processor, data: &mut [f32; 256]) {
    p.rack.process(data)
}

#[path = "../crates/mortar-codecs/src/voice.rs"]
mod voice;
#[repr(C)]
#[derive(Default)]
pub struct Speech {
    settings: [f32; 4],
    filter: voice::Voice,
}
#[no_mangle]
pub fn speech() -> *mut Speech {
    Box::into_raw(Box::default())
}
#[no_mangle]
pub fn set_voice(p: &mut Speech) {
    p.filter.configure(p.settings.map(f64::from))
}
#[no_mangle]
pub fn render_voice(p: &mut Speech, data: &mut [f32; 256]) {
    for pair in data.chunks_exact_mut(2) {
        pair.copy_from_slice(&p.filter.process(pair[0], pair[1]));
    }
}
