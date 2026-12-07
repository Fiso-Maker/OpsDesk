import { createApp } from './app';

async function main() {
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1');
}

main().catch(error => {
  console.error('OpsDesk startup failed:', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
