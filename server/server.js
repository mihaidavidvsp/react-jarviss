const express = require('express');
const app = express();
const port = process.env.PORT || 5000;
const ollama = require('ollama').default;;

app.use(express.json());

app.get('/', (req, res) => {
  res.json({ message: 'Express server is running and healthy!' });
});

app.get('/api/hello', (req, res) => {
  res.json({ message: 'Hello from Express!' });
});

app.post('/api/chat-with-ollama', async (req, res) => {
  const { prompt } = req.body; 
  const modelName = 'llama3.1'; 

  if (!prompt) {
    return res.status(400).json({ error: 'Prompt is required in the request body.' });
  }

  try {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const responseStream = await ollama.chat({
      model: modelName,
      messages: [{ role: 'user', content: prompt }],
      stream: true, 
    });


    for await (const chunk of responseStream) {
      res.write(JSON.stringify({
        success: true,
        ollamaResponseChunk: chunk.message.content || '' 
      }) + '\n'); 
    }

    res.end();

  } catch (error) {
    console.error('Error communicating with Ollama:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to communicate with Ollama server.',
      details: error.message,
    });
  }
});

app.listen(port, () => {
  console.log(`Express server listening at http://localhost:${port}`);
});