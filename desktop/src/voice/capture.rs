//! No files. Downmix at the device's rate and average over each output period.
//! Four minutes of mono, 16-bit, 16 kHz WAV fits the service's 8 MiB limit.
use anyhow::{Context, Result, ensure};
use cpal::{FromSample, Sample, SampleFormat, SizedSample, traits::{DeviceTrait, HostTrait, StreamTrait}};
use std::{io::Cursor, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}};

use std::{sync::mpsc, time::{Duration, Instant}};

const SECONDS: u32 = 240;
const RATE: u32 = 16_000;

struct Pcm {
    source: u32,
    rate: u32,
    channels: usize,
    phase: u32,
    sum: f32,
    count: usize,
    samples: Vec<i16>,
}

impl Pcm {
    fn new(source: u32, channels: usize) -> Self {
        let rate = source.min(RATE);
        Self { source, rate, channels, phase: 0, sum: 0., count: 0,
            samples: Vec::with_capacity((rate * SECONDS) as usize) }
    }

    fn push<T: Sample>(&mut self, data: &[T]) where f32: FromSample<T> {
        for frame in data.chunks_exact(self.channels) {
            if self.samples.len() >= (self.rate * SECONDS) as usize { break; }
            for &channel in frame { self.sum += channel.to_sample::<f32>(); }
            self.count += self.channels;
            self.phase += self.rate;
            if self.phase >= self.source {
                self.samples.push(((self.sum / self.count as f32) * i16::MAX as f32).round() as i16);
                self.phase -= self.source;
                self.sum = 0.;
                self.count = 0;
            }
        }
    }

    fn wav(&self) -> Result<(Vec<u8>, u32)> {
        ensure!(self.samples.iter().any(|v| *v != 0), "No sound came through. Check your microphone and allow microphone access in system settings.");
        let mut bytes = Vec::with_capacity(44 + 2 * self.samples.len());
        let mut out = hound::WavWriter::new(Cursor::new(&mut bytes), hound::WavSpec {
            channels: 1, sample_rate: self.rate, bits_per_sample: 16, sample_format: hound::SampleFormat::Int,
        })?;
        for &v in &self.samples { out.write_sample(v)?; }
        out.finalize()?;
        Ok((bytes, (self.samples.len() as u32).div_ceil(self.rate)))
    }
}

pub(super) enum Event { Listening, Audio(Vec<u8>, u32) }

// macOS streams are not Send. Open, wait and close on one dedicated thread,
// never on GPUI's render thread. The UI owns the only sender of Finish.
pub(super) fn start() -> (mpsc::Sender<()>, async_channel::Receiver<Result<Event>>) {
    let (finish, stop) = mpsc::channel();
    let (events, rx) = async_channel::bounded(2);
    std::thread::spawn(move || {
        let capture = match Capture::open() {
            Ok(capture) => capture,
            Err(e) => { let _ = events.send_blocking(Err(e)); return; }
        };
        if events.send_blocking(Ok(Event::Listening)).is_err() { return; }
        let start = Instant::now();
        while !capture.failed() && start.elapsed().as_secs() < u64::from(SECONDS) {
            match stop.recv_timeout(Duration::from_millis(250)) {
                Ok(()) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
            }
        }
        let _ = events.send_blocking(capture.finish().map(|(wav, seconds)| Event::Audio(wav, seconds)));
    });
    (finish, rx)
}

struct Capture {
    stream: Option<cpal::Stream>,
    pcm: Arc<Mutex<Pcm>>,
    failed: Arc<AtomicBool>,
}

impl Capture {
    pub(super) fn open() -> Result<Self> {
        if cfg!(feature = "mock-smoke") {
            // Never open a real device in the hidden-window tests.
            let mut pcm = Pcm::new(48_000, 2);
            pcm.push(&vec![0.125_f32; 96_000]);
            return Ok(Self { stream: None, pcm: Arc::new(Mutex::new(pcm)), failed: Arc::default() });
        }
        let device = cpal::default_host().default_input_device().context("Connect a microphone to dictate.")?;
        let input = device.default_input_config().context("Check your microphone in system settings.")?;
        let config = input.config();
        ensure!(config.channels > 0 && config.sample_rate.0 > 0, "Check your microphone in system settings.");
        let pcm = Arc::new(Mutex::new(Pcm::new(config.sample_rate.0, config.channels as usize)));
        let failed = Arc::new(AtomicBool::new(false));
        let stream = match input.sample_format() {
            SampleFormat::F32 => listen::<f32>,
            SampleFormat::I16 => listen::<i16>,
            SampleFormat::U16 => listen::<u16>,
            SampleFormat::I32 => listen::<i32>,
            SampleFormat::F64 => listen::<f64>,
            _ => anyhow::bail!("Choose another microphone in system settings."),
        }(&device, &config, pcm.clone(), failed.clone()).context("Check microphone access in system settings.")?;
        stream.play().context("Couldn’t start the microphone.")?;
        Ok(Self { stream: Some(stream), pcm, failed })
    }

    pub(super) fn failed(&self) -> bool { self.failed.load(Ordering::Relaxed) }

    pub(super) fn finish(self) -> Result<(Vec<u8>, u32)> {
        drop(self.stream);
        ensure!(!self.failed.load(Ordering::Relaxed), "The microphone disconnected. Try again.");
        self.pcm.lock().map_err(|_| anyhow::anyhow!("Couldn’t read the recording."))?.wav()
    }
}

fn listen<T: SizedSample>(device: &cpal::Device, config: &cpal::StreamConfig, pcm: Arc<Mutex<Pcm>>, failed: Arc<AtomicBool>) -> Result<cpal::Stream>
where f32: FromSample<T> {
    // Only the callback touches the buffer until the device closes.
    Ok(device.build_input_stream(config, move |data: &[T], _| {
        if let Ok(mut pcm) = pcm.try_lock() { pcm.push(data); }
    }, move |_| failed.store(true, Ordering::Relaxed), None)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_to_mono_at_fractional_rates_across_callbacks() {
        let mut pcm = Pcm::new(44_100, 2);
        for _ in 0..100 { pcm.push(&[0.25_f32, 0.75].repeat(441)); }
        let (bytes, seconds) = pcm.wav().unwrap();
        assert_eq!(seconds, 1);
        let mut audio = hound::WavReader::new(Cursor::new(bytes)).unwrap();
        assert_eq!(audio.spec().channels, 1);
        assert_eq!(audio.spec().sample_rate, RATE);
        assert_eq!(audio.duration(), RATE);
        assert!(audio.samples::<i16>().all(|v| v.unwrap() == 16_384));
    }

    #[test]
    fn silence_is_never_uploaded_and_long_audio_fits() {
        let mut pcm = Pcm::new(8_000, 1);
        pcm.push(&[0i16; 800]);
        assert!(pcm.wav().is_err());
        let mut pcm = Pcm::new(RATE, 1);
        pcm.samples.resize((RATE * SECONDS) as usize - 1, 1);
        pcm.push(&[123i16; 32]);
        assert_eq!(pcm.samples.len(), (RATE * SECONDS) as usize);
        assert!(44 + pcm.samples.len() * 2 < 8 * 1024 * 1024);
    }
}
