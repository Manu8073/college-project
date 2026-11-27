import express, { Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const port = process.env.PORT || 4000;

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Health check
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'NETRA backend proxy' });
});

// Scene analysis proxy endpoint (Gemini Flash only)
app.post('/api/scene', async (req: Request, res: Response) => {
  const { prompt } = req.body;
  if (!prompt) {
    return res.status(400).json({ error: 'Missing prompt' });
  }

  // Placeholder for Phase 5 Gemini Flash integration
  return res.json({
    description: 'Scene proxy endpoint ready.',
    cached: false,
  });
});

// Navigation proxy endpoint (Google Routes)
app.post('/api/navigate', async (req: Request, res: Response) => {
  const { destination } = req.body;
  if (!destination) {
    return res.status(400).json({ error: 'Missing destination' });
  }

  return res.json({
    route: 'Navigation proxy endpoint ready.',
  });
});

app.listen(port, () => {
  console.log(`NETRA backend proxy listening on port ${port}`);
});
