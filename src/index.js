import { mergeConfig } from './config.js';
import { LoadBalancer } from './core/loadBalancer.js';
import { AutoScaler } from './core/autoScaler.js';
import { BackendCluster } from './server/backendCluster.js';
import { ControlPlane } from './server/controlPlane.js';

export async function startEquiFlow(overrides = {}) {
  const config = mergeConfig(overrides);
  const cluster = new BackendCluster();

  const spawnedBackends = [];
  for (const spec of config.initialBackends) {
    const worker = await cluster.spawn(spec);
    spawnedBackends.push({ ...spec, port: worker.port });
  }

  config.initialBackends = spawnedBackends;
  const lb = new LoadBalancer(config);
  const proxyAddr = await lb.start();
  config.proxyPort = proxyAddr.port;

  const autoScaler = new AutoScaler({
    pool: lb.pool,
    cluster,
    healthChecker: lb.healthChecker,
    metrics: lb.metrics,
    options: config.autoScaler,
    onChange: (event) => lb.emit('event', { ...event, source: 'autoscaler' }),
  });
  autoScaler.start();

  const controlPlane = new ControlPlane(lb, cluster, config, autoScaler);
  const controlAddr = await controlPlane.start();
  config.controlPort = controlAddr.port;

  return {
    config,
    cluster,
    lb,
    autoScaler,
    controlPlane,
    async stop() {
      autoScaler.stop();
      await controlPlane.stop();
      await lb.stop();
      await cluster.stopAll();
    },
  };
}

const isDirectRun = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;

if (isDirectRun) {
  const app = await startEquiFlow();
  const { proxyPort, controlPort, initialBackends, algorithm } = app.config;

  console.log('');
  console.log('EquiFlow Layer-7 HTTP Load Balancer');
  console.log('-----------------------------------');
  console.log(`Control Dashboard : http://localhost:${controlPort}`);
  console.log(`Reverse Proxy     : http://localhost:${proxyPort}`);
  console.log(`Active Algorithm  : ${algorithm}`);
  console.log(`Backend Workers   : ${initialBackends.map((b) => `${b.id}(:${b.port}, w=${b.weight})`).join(', ')}`);
  console.log('Press Ctrl+C to shut down gracefully.\n');

  const shutdown = async () => {
    console.log('\nShutting down EquiFlow...');
    await app.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
