// 模拟一个苹果CMS V10 采集源 + 图床 + HLS，用于本地端到端验证
import http from 'node:http';
import zlib from 'node:zlib';

function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const off = y * (w * 3 + 1);
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      const p = off + 1 + x * 3;
      // 斜条纹 + 色块，肉眼能看出“确实是图”
      const band = ((x + y) % 90) < 45 ? 1 : 0.82;
      raw[p] = Math.min(255, rgb[0] * band);
      raw[p + 1] = Math.min(255, rgb[1] * band);
      raw[p + 2] = Math.min(255, rgb[2] * band);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  function crc32(buf) {
    let c, crc = 0xffffffff;
    for (let n = 0; n < buf.length; n++) {
      c = (crc ^ buf[n]) & 0xff;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const POSTER = png(480, 720, [70, 120, 220]);
const BANNER = png(1280, 720, [30, 160, 140]);

const LIST = (wd) => ({
  code: 200, msg: 'ok',
  page: 1, pagecount: 1, limit: 20, total: 2,
  list: [
    { vod_id: 1, vod_name: wd || '庆余年', vod_pic: 'http://127.0.0.1:18001/img/poster.png',
      vod_remarks: '全 46 集', vod_year: '2019', vod_area: '中国大陆', type_name: '国产剧' },
    { vod_id: 2, vod_name: (wd || '庆余年') + ' 第二季', vod_pic: 'http://127.0.0.1:18001/img/banner.png',
      vod_remarks: '更新至 30 集', vod_year: '2024', vod_area: '中国大陆', type_name: '国产剧' },
  ],
});

const DETAIL = {
  code: 200, msg: 'ok',
  list: [{
    vod_id: 1, vod_name: '庆余年', vod_pic: 'http://127.0.0.1:18001/img/poster.png',
    vod_content: '一个少年带着现代记忆闯荡古代朝堂的故事。',
    vod_year: '2019', vod_area: '中国大陆', type_name: '国产剧',
    vod_remarks: '全 46 集',
    vod_play_from: 'm3u8',
    vod_play_url: Array.from({ length: 46 }, (_, i) =>
      `第${i + 1}集$http://127.0.0.1:18001/hls/ep${i + 1}.m3u8`).join('#'),
  }],
};

const MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
720p/index.m3u8
`;
const MEDIA = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:4.0,
seg0.ts
#EXTINF:4.0,
seg1.ts
#EXT-X-ENDLIST
`;

const hits = [];

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  hits.push(u.pathname + u.search);
  const send = (type, body) => {
    res.writeHead(200, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    res.end(body);
  };
  if (u.pathname.endsWith('/api.php/provide/vod/') || u.pathname.endsWith('/api.php/provide/vod')) {
    if (u.searchParams.get('ids')) return send('application/json', JSON.stringify(DETAIL));
    return send('application/json', JSON.stringify(LIST(u.searchParams.get('wd'))));
  }
  if (u.pathname === '/img/poster.png') return send('image/png', POSTER);
  if (u.pathname === '/img/banner.png') return send('image/png', BANNER);
  if (u.pathname.endsWith('.m3u8')) {
    return send('application/vnd.apple.mpegurl', u.pathname.endsWith('/index.m3u8') || u.pathname === '/hls/ep1.m3u8' ? MASTER : MEDIA);
  }
  if (u.pathname.endsWith('.ts')) {
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    return res.end(Buffer.alloc(188 * 10));
  }
  if (u.pathname === '/hits') return send('application/json', JSON.stringify(hits.slice(-40)));
  if (u.pathname === '/reset') { hits.length = 0; return send('text/plain', 'ok'); }
  res.writeHead(404); res.end('nope');
});
srv.listen(18001, '127.0.0.1', () => console.log('mock ready on 18001'));
