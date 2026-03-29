const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = 3456;

const HTML_FILE = path.join(__dirname, 'gerador-de-imagens (1).html');

// --- AI Horde (free, no signup, anonymous key "0000000000") ---

function fetchJSON(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = https.request(parsed, {
      method: options.method || 'GET',
      headers: options.headers || {},
      timeout: 30000,
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data), headers: res.headers }); }
        catch { resolve({ status: res.statusCode, body: data, headers: res.headers }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
    if (options.body) req.write(options.body);
    req.end();
  });
}

function downloadImage(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 30000 }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        return downloadImage(res.headers.location).then(resolve).catch(reject);
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, buffer: Buffer.concat(chunks), contentType: res.headers['content-type'] }));
    }).on('error', reject);
  });
}

async function generateWithAIHorde(prompt, width, height) {
  // Clamp dimensions to multiples of 64, max 1024
  const w = Math.min(1024, Math.round((parseInt(width) || 512) / 64) * 64);
  const h = Math.min(1024, Math.round((parseInt(height) || 512) / 64) * 64);

  // Step 1: Submit async generation
  const submitRes = await fetchJSON('https://aihorde.net/api/v2/generate/async', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apikey': '0000000000' },
    body: JSON.stringify({
      prompt: prompt,
      params: { width: w, height: h, steps: 25, cfg_scale: 7 },
      nsfw: false,
      models: ['stable_diffusion'],
      r2: true,
    }),
  });

  if (submitRes.status !== 202) {
    throw new Error(`AI Horde submit failed (HTTP ${submitRes.status}): ${JSON.stringify(submitRes.body)}`);
  }

  const jobId = submitRes.body.id;
  console.log(`  [HORDE] Job submitted: ${jobId}`);

  // Step 2: Poll for completion (max ~2 min)
  for (let i = 0; i < 24; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const checkRes = await fetchJSON(`https://aihorde.net/api/v2/generate/check/${jobId}`);
    console.log(`  [HORDE] Poll ${i + 1}: done=${checkRes.body.done} queue=${checkRes.body.queue_position} wait=${checkRes.body.wait_time}s`);
    if (checkRes.body.done) break;
  }

  // Step 3: Get result
  const resultRes = await fetchJSON(`https://aihorde.net/api/v2/generate/status/${jobId}`);
  if (!resultRes.body.done || !resultRes.body.generations || resultRes.body.generations.length === 0) {
    throw new Error('AI Horde generation failed or timed out');
  }

  const gen = resultRes.body.generations[0];
  console.log(`  [HORDE] Done! Model: ${gen.model}, Seed: ${gen.seed}`);

  // gen.img is a signed R2 URL
  if (gen.img.startsWith('http')) {
    const imgData = await downloadImage(gen.img);
    return { buffer: imgData.buffer, contentType: imgData.contentType || 'image/webp' };
  } else {
    // base64 fallback
    return { buffer: Buffer.from(gen.img, 'base64'), contentType: 'image/webp' };
  }
}

const server = http.createServer((req, res) => {
  const parsed = new URL(req.url, `http://localhost:${PORT}`);

  // API proxy endpoint
  if (parsed.pathname === '/api/generate') {
    const prompt = parsed.searchParams.get('prompt');
    const width = parsed.searchParams.get('width') || '512';
    const height = parsed.searchParams.get('height') || '512';

    if (!prompt) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing prompt parameter' }));
      return;
    }

    console.log(`[GENERATE] prompt="${prompt.substring(0, 60)}..." ${width}x${height}`);

    generateWithAIHorde(prompt, width, height)
      .then(({ buffer, contentType }) => {
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Disposition': 'inline',
          'Cache-Control': 'no-cache',
          'Content-Length': buffer.length,
        });
        res.end(buffer);
      })
      .catch((err) => {
        console.error('[ERROR]', err.message);
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Falha ao gerar imagem', detail: err.message }));
      });
    return;
  }

  // Serve HTML
  if (parsed.pathname === '/' || parsed.pathname === '/index.html') {
    fs.readFile(HTML_FILE, 'utf8', (err, data) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Erro ao ler arquivo HTML');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`\n  Nano Banana Server rodando em: http://localhost:${PORT}`);
  console.log(`  Usando: AI Horde (free, anonymous, no signup)\n`);
});
