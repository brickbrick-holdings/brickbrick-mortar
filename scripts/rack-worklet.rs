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
