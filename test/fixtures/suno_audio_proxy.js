import { createServer } from 'node:http';

if (process.send && process.argv.includes('--proxy-fixture')) {
  const { sunoAudio, sunoAudioRoute, useSunoTrackStore } = await import('../../src/suno_audio.js');
  process.once('message', ({ device, token, generationId, track }) => {
    Object.assign(sunoAudio, { allowLoopbackForTests: true, headersTimeoutMs: 2000, idleTimeoutMs: 2000 });
    useSunoTrackStore({
      async findTrack(accountId, id, n) {
        return accountId === device.id && id === generationId && n === 1 ? track : { generation: false };
      },
    });

    const server = createServer(async (req, res) => {
      const handled = await sunoAudioRoute(req, res, new URL(req.url, 'http://pia.test'), {
        authenticateDevice: async (header) => header === 'Bearer ' + token ? device : null,
      });
      if (!handled) { res.writeHead(404); res.end(); }
      // O pico nativo de RSS do subprocesso inclui alocações entre duas voltas do event loop.
      process.send({ peakRSS: process.resourceUsage().maxRSS * 1024 });
    });
    process.once('disconnect', () => {
      server.closeAllConnections();
      server.close();
    });
    server.listen(0, '127.0.0.1', () => {
      process.send({ port: server.address().port, pid: process.pid, baselineRSS: process.memoryUsage.rss() });
    });
  });
}
