/**
 * Vercel serverless entry: every /api/* request is routed here (see vercel.json).
 * Services are created once per warm instance; all state lives in Firestore.
 */
import { createApp, createServices } from '../src/server/app.js';

// A stray rejected promise must never take the whole function down
process.on('unhandledRejection', (err) => {
  console.error('Unhandled rejection:', err instanceof Error ? err.message : err);
});

const app = createApp(createServices({ serverless: true }));

export default app;
