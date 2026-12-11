import { command } from '../lib/ffmpeg.js';

export const fixtureTimes = [0, 40_000, 101_000, 121_000, 180_000, 250_000, 280_000];

export async function makeFixture(path, times = fixtureTimes) {
  const pts = times.slice(0, -1).reduceRight((tail, value, index) => 'if(eq(N,' + index + '),' + value + ',' + tail + ')', String(times.at(-1)));
  await command('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-filter_threads', '1',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25:duration=0.28',
    '-vf', "settb=1/1000000,setpts='" + pts + "'", '-an', '-frames:v', '7', '-c:v', 'libx264',
    '-threads', '1', '-preset', 'ultrafast', '-qp', '0', '-bf', '0', '-pix_fmt', 'yuv420p',
    '-fps_mode', 'passthrough', '-enc_time_base', '1/1000000', '-video_track_timescale', '1000000',
    '-bsf:v', "setts=duration='if(eq(N,6),60000,DURATION)'", path]);
}
