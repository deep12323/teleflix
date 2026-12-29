import fs from 'fs';
import net from 'net';
import { spawn } from 'child_process';
import { shell } from 'electron';
import { AppSettings } from './types';
import { TeleflixLogger } from './logger';

interface DetectedPlayer {
  id: 'mpv' | 'vlc' | 'custom';
  name: string;
  executable: string;
}

const WINDOWS_MPV_PATHS = [
  'C:\\Program Files\\mpv\\mpv.exe',
  'C:\\Program Files (x86)\\mpv\\mpv.exe',
  'C:\\mpv\\mpv.exe',
  `${process.env.LOCALAPPDATA || ''}\\Programs\\mpv\\mpv.exe`
];

const WINDOWS_VLC_PATHS = [
  'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
  'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe'
];

export function detectPlayers(settings: AppSettings): DetectedPlayer[] {
  const found: DetectedPlayer[] = [];
  if (settings.customPlayerPath && fs.existsSync(settings.customPlayerPath)) {
    found.push({ id: 'custom', name: 'Custom Player', executable: settings.customPlayerPath });
  }
  const mpv = WINDOWS_MPV_PATHS.find((p) => p && fs.existsSync(p));
  if (mpv) found.push({ id: 'mpv', name: 'MPV Player', executable: mpv });

  const vlc = WINDOWS_VLC_PATHS.find((p) => p && fs.existsSync(p));
  if (vlc) found.push({ id: 'vlc', name: 'VLC Media Player', executable: vlc });

  return found;
}

function queryMpvProperty(pipePath: string, property: string): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = net.createConnection(pipePath);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, 1000);

    socket.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    socket.on('connect', () => {
      socket.write(JSON.stringify({ command: ['get_property', property] }) + '\n');
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const line = buffer.split('\n')[0];
      if (!line) return;
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(line) as { data?: number; error?: string };
        resolve(typeof parsed.data === 'number' ? parsed.data : null);
      } catch {
        resolve(null);
      } finally {
        socket.end();
      }
    });
  });
}

export async function launchExternalPlayer(
  url: string,
  title: string,
  startPositionMs: number,
  settings: AppSettings,
  logger: TeleflixLogger,
  onProgress?: (positionMs: number, durationMs: number) => void,
  onExit?: () => void
): Promise<{ launched: string }> {
  const players = detectPlayers(settings);
  const startSec = Math.max(0, Math.floor(startPositionMs / 1000));

  const trySelect = (): DetectedPlayer | undefined => {
    if (settings.preferredPlayer === 'system') return undefined;
    if (settings.preferredPlayer === 'custom') return players.find((p) => p.id === 'custom');
    if (settings.preferredPlayer === 'mpv') return players.find((p) => p.id === 'mpv');
    if (settings.preferredPlayer === 'vlc') return players.find((p) => p.id === 'vlc');
    return players.find((p) => p.id === 'mpv') || players.find((p) => p.id === 'vlc') || players[0];
  };

  const chosen = trySelect();
  if (chosen) {
    const args: string[] = [];
    let ipcPipe: string | null = null;

    if (chosen.id === 'mpv') {
      args.push(`--force-media-title=${title}`);
      if (startSec > 3) args.push(`--start=${startSec}`);
      if (process.platform === 'win32' && onProgress) {
        ipcPipe = `\\\\.\\pipe\\teleflix-mpv-${Date.now()}`;
        args.push(`--input-ipc-server=${ipcPipe}`);
      }
      args.push(url);
    } else if (chosen.id === 'vlc') {
      args.push(`--meta-title=${title}`);
      if (startSec > 3) args.push(`--start-time=${startSec}`);
      args.push(url);
    } else if (chosen.id === 'custom') {
      const exeLower = chosen.executable.toLowerCase();
      if (exeLower.includes('mpv')) {
        args.push(`--force-media-title=${title}`);
        if (startSec > 3) args.push(`--start=${startSec}`);
        if (process.platform === 'win32' && onProgress) {
          ipcPipe = `\\\\.\\pipe\\teleflix-mpv-${Date.now()}`;
          args.push(`--input-ipc-server=${ipcPipe}`);
        }
      } else if (exeLower.includes('vlc')) {
        args.push(`--meta-title=${title}`);
        if (startSec > 3) args.push(`--start-time=${startSec}`);
      } else if (exeLower.includes('mpc-hc') || exeLower.includes('mpc-be') || exeLower.includes('mpc64')) {
        if (startPositionMs > 3000) args.push('/start', String(Math.floor(startPositionMs)));
      }
      args.push(url);
    } else {
      args.push(url);
    }

    logger.log('Player', `Launching ${chosen.name} for "${title}" (start=${startSec}s)`);
    const child = spawn(chosen.executable, args, {
      detached: true,
      stdio: 'ignore'
    });

    if (ipcPipe && onProgress) {
      const pipe = ipcPipe;
      const poll = setInterval(async () => {
        const pos = await queryMpvProperty(pipe, 'time-pos');
        const dur = await queryMpvProperty(pipe, 'duration');
        if (pos !== null) {
          onProgress(Math.round(pos * 1000), dur ? Math.round(dur * 1000) : 0);
        }
      }, 4000);
      child.on('exit', () => {
        clearInterval(poll);
        onExit?.();
      });
      setTimeout(() => clearInterval(poll), 6 * 60 * 60 * 1000);
    } else if (onExit) {
      child.on('exit', () => onExit());
    }

    child.unref();
    return { launched: chosen.name };
  }

  logger.log('Player', `Opening system default handler for "${title}" (cache will be cleared on app exit/restart)`);
  await shell.openExternal(url);
  return { launched: 'System Default' };
}
