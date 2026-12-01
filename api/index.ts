/**
 * Vercel serverless entry: every /api/* request is routed here (see vercel.json).
 * Services are created once per warm instance; all state lives in Firestore.
 */
import { createApp, createServices } from '../src/server/app.js';

const app = createApp(createServices({ serverless: true }));

export default app;
