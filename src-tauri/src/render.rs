use crate::lifecycle::MediaChild;
use crate::{
    media::{args, cmd, msg, Studio, R},
    model::{Clip, Project},
};
use std::{path::Path, process::Stdio};
use tokio::io::{AsyncBufReadExt, BufReader};
pub fn gain_expression(c: &Clip, fps: f64) -> String {
    let keys = c.keys.iter().map(|k| (k.frame, k.db)).collect::<Vec<_>>();
    let value = if keys.is_empty() {
        "0".to_owned()
    } else {
        curve(&keys, &format!("(t*{fps})"))
    };
    format!("pow(10,({}+{value})/20)", c.gain_db)
}
// AVExpr's balanced interval tree keeps long automation lanes within its recursion limit.
fn curve(keys: &[(i64, f64)], clock: &str) -> String {
    if keys.len() == 1 {
        return format!("{:.7}", keys[0].1);
    }
    if keys.len() == 2 {
        let ((a, x), (b, y)) = (keys[0], keys[1]);
        if (x - y).abs() < 0.0000001 {
            return format!("{x:.7}");
        }
        return format!("({x:.7}+({:.7})*clip(({clock}-{a})/{},0,1))", y - x, b - a);
    }
    let mid = keys.len() / 2;
    format!(
        "if(lte({clock},{}),{},{})",
        keys[mid].0,
        curve(&keys[..=mid], clock),
        curve(&keys[mid..], clock)
    )
}
fn motion_filter(c: &Clip, w: u32, h: u32) -> String {
    let key = |f: fn(&crate::model::TransformKey) -> f64| {
        curve(
            &c.motion.iter().map(|k| (k.frame, f(k))).collect::<Vec<_>>(),
            "in",
        )
    };
    let x = key(|k| k.x);
    let y = key(|k| k.y);
    let scale = key(|k| k.scale);
    let angle = key(|k| k.rotation.to_radians());
    let mut filter = String::from(
        "format=yuva444p,pad=iw+4:ih+4:2:2:color=black@0,perspective=sense=destination:eval=frame",
    );
    for (i, (sx, sy)) in [(-1, -1), (1, -1), (-1, 1), (1, 1)].into_iter().enumerate() {
        filter.push_str(&format!(":x{i}='2+{w}*({x})+({scale})*({sx}*W/2*cos({angle})-({sy})*H/2*sin({angle}))':y{i}='2+{h}*({y})+({scale})*({sx}*W/2*sin({angle})+({sy})*H/2*cos({angle}))'"));
    }
    format!("{filter},crop={w}:{h}:2:2,format=gbrap")
}
fn color_filters(c: &Clip) -> String {
    if c.exposure == 0. && c.contrast == 1. && c.saturation == 1. && c.temperature == 0. {
        return String::new();
    }
    let mult = 2f64.powf(c.exposure) * c.contrast;
    let base = 127.5 * (1. - c.contrast);
    let temp = 32. * c.temperature;
    let s = c.saturation;
    let a = (1. - s) * 0.2126;
    let b = (1. - s) * 0.7152;
    let d = (1. - s) * 0.0722;
    format!("lutrgb=r='clip(val*{mult}+{},0,255)':g='clip(val*{mult}+{base},0,255)':b='clip(val*{mult}+{},0,255)',colorchannelmixer=rr={}:rg={b}:rb={d}:gr={a}:gg={}:gb={d}:br={a}:bg={b}:bb={},",base+temp,base-temp,a+s,b+s,d+s)
}
struct Graph {
    lines: Vec<String>,
    serial: usize,
}
impl Graph {
    fn line(&mut self, expr: String) -> String {
        self.serial += 1;
        let id = format!("n{}", self.serial);
        self.lines.push(format!("{expr}[{id}]"));
        format!("[{id}]")
    }
}
fn apply_look(g: &mut Graph, input: String, c: &Clip, st: &Studio, wd: &Path) -> R<String> {
    if c.look.is_empty() || c.intensity == 0. {
        return Ok(input);
    }
    let name = format!("look{}.cube", g.serial);
    crate::looks::write_cube(&st.root, &c.look, wd.join(&name))?;
    if c.intensity == 1. {
        return Ok(g.line(format!("{input}lut3d=file={name}:interp=trilinear")));
    }
    let n = g.serial;
    g.lines.push(format!("{input}split[orig{n}][lut{n}]"));
    let lut = g.line(format!("[lut{n}]lut3d=file={name}:interp=trilinear"));
    Ok(g.line(format!(
        "[orig{n}]{lut}blend=all_mode=normal:all_opacity={}",
        1. - c.intensity
    )))
}
fn transition_filter(kind: &str) -> String {
    let expr=match kind{
      "fadeblack"=>"if(eq(PLANE,3),if(gt(P,0.5),A,B),if(gt(P,0.5),A*(2*P-1),B*(1-2*P)))".into(),
      "fadewhite"=>"if(eq(PLANE,3),if(gt(P,0.5),A,B),if(gt(P,0.5),255+(A-255)*(2*P-1),255+(B-255)*(1-2*P)))".into(),
      "flash"=>"if(eq(PLANE,3),A*P+B*(1-P),min(255,A*P+B*(1-P)+255*pow(1-abs(2*P-1),4)))".into(),
      "diagonal"=>"if(lt((X/W+Y/H)/2,1-P),B,A)".into(),
      "circleopen"|"circleclose"=>{let dist="hypot(X-W/2,Y-H/2)/hypot(W/2,H/2)";if kind=="circleopen"{format!("if(lte({dist},1-P),B,A)")}else{format!("if(gte({dist},P),B,A)")}},
      "zoomin"|"zoomout"|"slideleft"|"slideright"|"slideup"=>{
         let sample=|prefix:&str,x:&str,y:&str|{let f=|i|format!("{prefix}{i}({x},{y})");format!("if(eq(PLANE,0),{},if(eq(PLANE,1),{},if(eq(PLANE,2),{},{})))",f(0),f(1),f(2),f(3))};
         match kind{"slideleft"=>format!("if(gte(X,W*P),{},A)",sample("b","X-W*P","Y")),"slideright"=>format!("if(lt(X,W*(1-P)),{},A)",sample("b","X+W*P","Y")),"slideup"=>format!("if(gte(Y,H*P),{},A)",sample("b","X","Y-H*P")),
         "zoomin"=>format!("{}*P+B*(1-P)",sample("a","(X-W/2)/(2-P)+W/2","(Y-H/2)/(2-P)+H/2")),
         _=>format!("A*P+{}*(1-P)",sample("b","(X-W/2)/(1+P)+W/2","(Y-H/2)/(1+P)+H/2"))}
      },
      "pushleft"=>return "slideleft".into(),"whip"=>return "smoothleft".into(),_=>return kind.into()
    };
    format!("custom:expr='{expr}'")
}
fn samples(fr: i64, fps: f64) -> i64 {
    ((mortar_engine::shift(fr, fps, 1.) as i128 * 48000 + mortar_engine::TPS as i128 / 2)
        / mortar_engine::TPS as i128) as i64
}
fn seconds(fr: i64, fps: f64) -> f64 {
    mortar_engine::seconds(mortar_engine::shift(fr, fps, 1.))
}
// Borrow material from inside each neighbor. Keep the seam and total sequence length fixed.
fn handles(
    g: &mut Graph,
    label: String,
    c: &Clip,
    incoming: i64,
    outgoing: i64,
    fps: f64,
    audio: bool,
) -> String {
    let pre = incoming - incoming / 2;
    let tail = outgoing / 2;
    let mut ranges = vec![];
    if incoming > 0 {
        ranges.push((0, pre, incoming))
    }
    if c.duration - tail > pre {
        ranges.push((pre, c.duration - tail, c.duration - tail - pre))
    }
    if outgoing > 0 {
        ranges.push((c.duration - tail, c.duration, outgoing))
    }
    if ranges.len() == 1 && ranges[0].2 == c.duration {
        return label;
    }
    let length = ranges.len();
    let mut branches = vec![];
    for _ in 0..length {
        g.serial += 1;
        branches.push(format!("[s{}]", g.serial))
    }
    g.lines.push(format!(
        "{label}{}split={length}{}",
        if audio { "a" } else { "" },
        branches.join("")
    ));
    let mut parts = vec![];
    for ((start, end, frames), branch) in ranges.into_iter().zip(branches) {
        let rate = (end - start) as f64 / frames as f64;
        let expr = if audio {
            format!("{branch}atrim=start_sample={}:end_sample={},asetpts=PTS-STARTPTS,asetrate={},aresample=48000,apad,atrim=end_sample={}",samples(start,fps),samples(end,fps),(48000.*rate).round(),samples(frames,fps))
        } else {
            format!("{branch}trim=start_frame={start}:end_frame={end},setpts=(PTS-STARTPTS)/{rate},fps={fps},tpad=stop_mode=clone:stop_duration=1,trim=end_frame={frames},setpts=PTS-STARTPTS")
        };
        parts.push(g.line(expr))
    }
    g.line(format!(
        "{}concat=n={length}:v={}:a={}",
        parts.join(""),
        if audio { 0 } else { 1 },
        if audio { 1 } else { 0 }
    ))
}
pub async fn render(
    st: &Studio,
    p: &Project,
    destination: &Path,
    height: u32,
    captions: bool,
    normalize: bool,
    notify: impl Fn(f64),
) -> R<()> {
    p.validate()?;
    let fps = p.fps;
    let end = p.end();
    if end == 0 {
        return Err("Add a clip before exporting".into());
    }
    if ![0, 240, 1080, 2160].contains(&height) {
        return Err("Unsupported export size".into());
    }
    let native_size = height == 0;
    let height = if native_size { 1080 } else { height };
    let big = ((height as f64 * 16. / 9. / 2.).round() as u32) * 2;
    let (w, h) = match p.aspect.as_str() {
        "16:9" => (big, height),
        "9:16" => (height, big),
        "4:3" => (((height as f64 * 4. / 3. / 2.).round() as u32) * 2, height),
        "custom" if native_size => (p.width, p.height),
        "custom" => (
            (((height as f64 * p.width as f64 / p.height as f64 / 2.).round() as u32) * 2).max(2),
            height,
        ),
        _ => (height, height),
    };
    let full = seconds(end, fps);
    let ff = st.tools().await?.0;
    let temp = tempfile::tempdir_in(&st.root).map_err(msg)?;
    let wd = temp.path();
    let mut flags = args(&["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]);
    let mut g = Graph {
        lines: vec![],
        serial: 0,
    };
    let mut base = g.line(format!(
        "color=black:s={w}x{h}:r={fps}:d={full},format=yuv444p"
    ));
    let mut mix = vec![];
    let mut index = 0;

    let solo = p.tracks.iter().any(|t| t.kind == "audio" && t.solo);
    for track in &p.tracks {
        let audio = track.kind == "audio";
        if track.muted || audio && solo && !track.solo {
            continue;
        }
        let mut clips = track
            .clips
            .iter()
            .filter(|c| !c.disabled && (captions || !c.caption))
            .collect::<Vec<_>>();
        clips.sort_by_key(|c| c.start);
        let mut group = String::new();
        let mut group_start = 0;
        for (i, c) in clips.iter().enumerate() {
            let find = |left: &str, right: &str| {
                p.transitions
                    .iter()
                    .find(|tr| tr.left == left && tr.right == right)
            };
            let inc = i.checked_sub(1).and_then(|j| find(&clips[j].id, &c.id));
            let out = clips.get(i + 1).and_then(|r| find(&c.id, &r.id));
            let dur = seconds(c.duration, fps);
            let (x, y, scale) = if !audio && !c.motion.is_empty() {
                (0.5, 0.5, 1.0)
            } else {
                (c.x, c.y, c.scale)
            };
            if c.adjustment {
                let n = g.serial;
                g.lines.push(format!("{base}split[lower{n}][effect{n}]"));
                let grade = color_filters(c);
                let cut=g.line(format!("[effect{n}]trim=start_frame={}:end_frame={},setpts=PTS-STARTPTS,format=gbrap,{grade}null",c.start,c.start+c.duration));
                let mut effect = apply_look(&mut g, cut, c, st, wd)?;
                if !c.motion.is_empty() {
                    effect = g.line(format!("{effect}{}", motion_filter(c, w, h)))
                } else if c.x != 0.5 || c.y != 0.5 || c.scale != 1. {
                    let mut layer = (*c).clone();
                    layer.motion = vec![crate::model::TransformKey {
                        frame: 0,
                        x: c.x,
                        y: c.y,
                        scale: c.scale,
                        rotation: 0.,
                    }];
                    effect = g.line(format!("{effect}{}", motion_filter(&layer, w, h)));
                }
                let start = seconds(c.start, fps);
                let timed = g.line(format!(
                    "{effect}format=rgba,colorchannelmixer=aa={},setpts=PTS+{start}/TB",
                    c.opacity
                ));
                base=g.line(format!("[lower{n}]{timed}overlay=eof_action=pass:repeatlast=0:format=auto:enable='gte(t,{start})*lt(t,{})'",seconds(c.start+c.duration,fps)));
                continue;
            }
            let content = if let Some(id) = &c.asset_id {
                let a = p
                    .assets
                    .iter()
                    .find(|a| &a.id == id)
                    .ok_or("Missing asset")?;
                let still = a.kind == "image";
                if still {
                    flags.extend(args(&["-loop", "1", "-framerate", &fps.to_string()]))
                } else {
                    flags.extend(args(&["-ss", &c.source_in.to_string()]))
                }
                flags.extend(args(&[
                    "-t",
                    &(dur * c.speed + 0.06).to_string(),
                    "-i",
                    st.source(id)?.to_str().ok_or("Invalid source path")?,
                ]));
                let n = index;
                index += 1;
                if audio {
                    let (l, r) = match c.fill.as_str() {
                        "leftFromRight" => ("c1", "c1"),
                        "rightFromLeft" => ("c0", "c0"),
                        "mono" => ("0.5*c0+0.5*c1", "0.5*c0+0.5*c1"),
                        _ => ("c0", "c1"),
                    };
                    let rate = if c.maintain_pitch {
                        format!("atempo={},atempo={}", c.speed.sqrt(), c.speed.sqrt())
                    } else {
                        format!("asetrate={},aresample=48000", (48000. * c.speed).round())
                    };
                    let rev = if c.reverse { "areverse," } else { "" };
                    let voice = c.voice_params().map(|[hz, q, gain, threshold]| {
                        let t = 10f64.powf(threshold / 20.);
                        format!("equalizer=f={hz}:t=q:w={q}:g={gain},acompressor=threshold={t}:ratio=4:attack=5:release=100:detection=peak:link=maximum,alimiter=limit=0.89125:level=0:latency=1,")
                    }).unwrap_or_default();
                    let mut f=format!("[{n}:a:0]atrim=duration={},aresample=48000,aformat=channel_layouts=stereo,{rev}{rate},{voice}pan=stereo|c0={l}|c1={r},pan=stereo|c0={}*c0|c1={}*c1,asetpts=PTS-STARTPTS,asetnsamples=n=32:p=0,volume='{}':eval=frame",dur*c.speed,1.-c.pan.max(0.),1.+c.pan.min(0.),gain_expression(c,fps));
                    let shape = match c.fade_curve.as_deref() {
                        Some("exponential") => "qua",
                        Some("logarithmic") => "squ",
                        _ => "tri",
                    };
                    if c.fade_in > 0 {
                        f.push_str(&format!(
                            ",afade=t=in:st=0:curve={shape}:d={}",
                            seconds(c.fade_in, fps)
                        ))
                    }
                    if c.fade_out > 0 {
                        f.push_str(&format!(
                            ",afade=t=out:curve={shape}:st={}:d={}",
                            seconds(c.duration - c.fade_out, fps),
                            seconds(c.fade_out, fps)
                        ))
                    }
                    g.line(format!(
                        "{f},apad,atrim=end_sample={},asetpts=PTS-STARTPTS",
                        samples(c.duration, fps)
                    ))
                } else {
                    let rev = if c.reverse && !still { "reverse," } else { "" };
                    let grade = color_filters(c);
                    let raw=g.line(format!("[{n}:v:0]trim=duration={span},{rev}setpts=(PTS-STARTPTS)/{},fps={fps},scale={}:{}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=rgba,{grade}colorchannelmixer=aa={},tpad=stop_mode=clone:stop_duration=1,trim=end_frame={}",c.speed,((w as f64*scale/2.).round() as u32).max(1)*2,((h as f64*scale/2.).round() as u32).max(1)*2,c.opacity,c.duration,span=dur*c.speed));
                    let raw = apply_look(&mut g, raw, c, st, wd)?;
                    let bg = g.line(format!(
                        "color=black@0:s={w}x{h}:r={fps}:d={dur},format=rgba"
                    ));
                    g.line(format!(
                        "{bg}{raw}overlay=x={w}*{}-w/2:y={h}*{}-h/2:format=auto,format=gbrap",
                        x, y
                    ))
                }
            } else {
                let size = (c.font_size * h as f64 / 1080. * scale).max(1.);
                let image = crate::fonts::raster(
                    st,
                    c.font_id.clone(),
                    c.text.clone().unwrap_or_default(),
                    c.color.clone(),
                    size,
                    w,
                    h,
                    &c.title_style,
                )
                .await?;
                flags.extend(args(&[
                    "-loop",
                    "1",
                    "-framerate",
                    &fps.to_string(),
                    "-t",
                    &dur.to_string(),
                    "-i",
                    image.to_str().ok_or("Invalid title path")?,
                ]));
                let n = index;
                index += 1;
                let raw = g.line(format!(
                    "[{n}:v]format=rgba,colorchannelmixer=aa={}",
                    c.opacity
                ));
                let bg = g.line(format!(
                    "color=black@0:s={w}x{h}:r={fps}:d={dur},format=rgba"
                ));
                g.line(format!(
                    "{bg}{raw}overlay=x={w}*{x}-w/2:y={h}*{y}-h/2:format=auto,format=gbrap"
                ))
            };
            let content = if !audio && !c.motion.is_empty() {
                g.line(format!("{content}{}", motion_filter(c, w, h)))
            } else {
                content
            };
            let mut content = content;
            if !audio && (c.fade_in > 0 || c.fade_out > 0) {
                let mut chain = "format=rgba".to_owned();
                if c.fade_in > 0 {
                    chain.push_str(&format!(",fade=t=in:s=0:n={}:alpha=1", c.fade_in))
                }
                if c.fade_out > 0 {
                    chain.push_str(&format!(
                        ",fade=t=out:s={}:n={}:alpha=1",
                        c.duration - c.fade_out,
                        c.fade_out
                    ))
                }
                content = g.line(format!("{content}{chain},format=gbrap"));
                if c.fade_black {
                    let bg = g.line(format!("color=black:s={w}x{h}:r={fps}:d={dur},format=rgba"));
                    content = g.line(format!("{bg}{content}overlay=format=auto,format=gbrap"));
                }
            }
            let prepared = handles(
                &mut g,
                content,
                c,
                inc.map_or(0, |t| t.duration),
                out.map_or(0, |t| t.duration),
                fps,
                audio,
            );
            if let Some(t) = inc {
                let d = seconds(t.duration, fps);
                group = if audio {
                    g.line(format!(
                        "{group}{prepared}acrossfade=ns={}:c1={1}:c2={1}",
                        samples(t.duration, fps),
                        if t.kind == "exponential" {
                            "qua"
                        } else {
                            "qsin"
                        }
                    ))
                } else {
                    {
                        let effect = transition_filter(&t.kind);
                        g.line(format!(
                            "{group}{prepared}xfade=transition={effect}:duration={d}:offset={}",
                            seconds(c.start - group_start - t.duration / 2, fps)
                        ))
                    }
                }
            } else {
                group = prepared;
                group_start = c.start
            }
            if out.is_none() {
                if audio {
                    mix.push(g.line(format!(
                        "{group}adelay={}S:all=1",
                        samples(group_start, fps)
                    )))
                } else {
                    let start = seconds(group_start, fps);
                    let layer = g.line(format!("{group}setpts=PTS+{start}/TB"));
                    base=g.line(format!("{base}{layer}overlay=eof_action=pass:repeatlast=0:format=auto:enable='gte(t,{start})*lt(t,{})'",seconds(c.start+c.duration,fps)))
                }
            }
        }
    }
    let sound = if mix.is_empty() {
        g.line(format!("anullsrc=r=48000:cl=stereo:d={full}"))
    } else {
        g.line(format!(
            "{}amix=inputs={}:normalize=0,apad,atrim=duration={full}{}",
            mix.join(""),
            mix.len(),
            if normalize {
                ",loudnorm=I=-16:TP=-1.5:LRA=11"
            } else {
                ""
            }
        ))
    };
    let pix = if w % 2 == 0 && h % 2 == 0 {
        "yuv420p"
    } else {
        "yuv444p"
    };
    let video = g.line(format!("{base}format={pix}"));
    std::fs::write(wd.join("graph.txt"), g.lines.join(";\n")).map_err(msg)?;
    let ext = destination
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if !["mp4", "webm"].contains(&ext) {
        return Err("Choose MP4 or WebM".into());
    }
    let staging = tempfile::Builder::new()
        .suffix(&format!(".{ext}"))
        .tempfile_in(destination.parent().ok_or("Missing output directory")?)
        .map_err(msg)?
        .into_temp_path();
    let info = cmd(&ff)
        .arg("-version")
        .tracked_output()
        .await
        .map_err(msg)?;
    let modern = String::from_utf8_lossy(&info.stdout)
        .split_whitespace()
        .nth(2)
        .and_then(|v| {
            v.trim_start_matches('n')
                .split('.')
                .next()?
                .parse::<u32>()
                .ok()
        })
        .is_none_or(|n| n >= 7);
    flags.extend(args(&[
        "-filter_complex_threads",
        "2",
        if modern {
            "-/filter_complex"
        } else {
            "-filter_complex_script"
        },
        "graph.txt",
        "-map",
        &video,
        "-map",
        &sound,
        "-t",
        &full.to_string(),
        "-threads",
        "4",
    ]));
    if ext == "mp4" {
        flags.extend(args(&[
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
        ]))
    } else {
        flags.extend(args(&[
            "-c:v",
            "libvpx-vp9",
            "-deadline",
            "realtime",
            "-cpu-used",
            "6",
            "-crf",
            "32",
            "-b:v",
            "0",
            "-c:a",
            "libopus",
        ]))
    }
    let mut acceleration = None;
    if ext == "mp4" && pix == "yuv420p" && height != 240 {
        for &encoder in mortar_codecs::AVCS {
            let mut check = cmd(&ff);
            let probe = check
                .args([
                    "-nostdin",
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color=s={w}x{h}:r={fps}"),
                    "-frames:v",
                    "1",
                    "-c:v",
                    encoder,
                    "-f",
                    "null",
                    "-",
                ])
                .tracked_output();
            if matches!(tokio::time::timeout(std::time::Duration::from_secs(4),probe).await,Ok(Ok(out)) if out.status.success())
            {
                acceleration = Some(encoder);
                break;
            }
        }
    }
    loop {
        let mut attempt = flags.clone();
        if let Some(encoder) = acceleration {
            let pos = attempt.iter().position(|s| s == "libx264").unwrap();
            let rate = format!(
                "{}k",
                ((w as f64 * h as f64 * fps * 0.00018) as u64).clamp(3000, 140000)
            );
            attempt.splice(pos..pos + 5, args(&[encoder, "-b:v", &rate]));
        }
        let mut child = cmd(&ff)
            .args(attempt)
            .args(["-progress", "pipe:1", "-nostats"])
            .arg(&staging)
            .current_dir(wd)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .tracked_spawn()
            .map_err(msg)?;
        let stderr = child.stderr.take().unwrap();
        let errors = tokio::spawn(async move {
            let mut s = String::new();
            let mut f = BufReader::new(stderr);
            tokio::io::AsyncReadExt::read_to_string(&mut f, &mut s)
                .await
                .ok();
            s
        });
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        while let Some(line) =
            tokio::time::timeout(std::time::Duration::from_secs(180), lines.next_line())
                .await
                .map_err(|_| "Export stopped reporting progress")?
                .map_err(msg)?
        {
            if let Some(v) = line
                .strip_prefix("out_time_us=")
                .and_then(|s| s.parse::<f64>().ok())
            {
                notify((v / 1e6 / full).clamp(0., 0.99))
            }
        }
        let status = child.wait().await.map_err(msg)?;
        let err = errors.await.map_err(msg)?;
        if status.success() {
            break;
        }
        if acceleration.take().is_none() {
            return Err(err);
        }
    }
    staging.persist(destination).map_err(msg)?;
    notify(1.0);
    Ok(())
}
