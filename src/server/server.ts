import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import type { Ctx } from './domain/context';
import { heartbeat, markRunning, markStopped, registerInstance, watchPeer } from './domain/recovery';
import { createApp } from './http/app';
import { createRealtime, type Realtime } from './realtime/io';
import { OutboxPublisher } from './realtime/publisher';

export interface ApiServerOptions {
  port: number;
  host?: string;
  instanceId?: string;
  /** Register with the recovery barrier (production default). */
  recoveryBarrier?: boolean;
  /** Watch the worker heartbeat and recovery-pause live events when it is lost. */
  watchWorker?: boolean;
}

export interface ApiServer {
  server: http.Server;
  realtime: Realtime;
  publisher: OutboxPublisher;
  port: number;
  instanceId: string;
  stop(opts?: { graceful?: boolean }): Promise<void>;
}

export async function startApiServer(ctx: Ctx, opts: ApiServerOptions): Promise<ApiServer> {
  const instanceId = opts.instanceId ?? `api-${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const barrier = opts.recoveryBarrier ?? true;
  let startedAt = new Date();

  // Recovery barrier BEFORE accepting any request or bid.
  if (barrier) {
    const reg = await registerInstance(ctx, 'api', instanceId);
    startedAt = reg.startedAt;
    if (reg.crashedInstances > 0) {
      ctx.log.warn({ crashedInstances: reg.crashedInstances, pausedAuctions: reg.pausedAuctions }, 'unclean API restart detected; live auctions recovery-paused');
    }
  }

  const server = http.createServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  const realtime = createRealtime(ctx, server);
  const app = createApp(ctx, { connectionInfo: (id) => realtime.connectionInfo(id), socketCount: () => realtime.socketCount() });
  server.on('request', app);
  const publisher = new OutboxPublisher(ctx, realtime);
  await publisher.start();
  await new Promise<void>((resolve) => server.listen(opts.port, opts.host ?? '0.0.0.0', resolve));

  const timers: NodeJS.Timeout[] = [];
  if (barrier) {
    await markRunning(ctx, instanceId);
    timers.push(setInterval(() => void heartbeat(ctx, instanceId).catch((err) => ctx.log.warn({ err }, 'heartbeat failed')), ctx.config.heartbeatMs));
  }
  if (opts.watchWorker ?? barrier) {
    timers.push(
      setInterval(() => {
        void watchPeer(ctx, 'worker', startedAt)
          .then((paused) => paused.length && ctx.log.warn({ paused }, 'worker heartbeat lost; live auctions recovery-paused'))
          .catch((err) => ctx.log.warn({ err }, 'watchdog failed'));
      }, ctx.config.heartbeatMs),
    );
  }

  const port = (server.address() as AddressInfo).port;
  return {
    server,
    realtime,
    publisher,
    port,
    instanceId,
    stop: async ({ graceful = true } = {}) => {
      timers.forEach(clearInterval);
      if (barrier && graceful) await markStopped(ctx, 'api', instanceId).catch((err) => ctx.log.error({ err }, 'markStopped failed'));
      await publisher.stop();
      await realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
