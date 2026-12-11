# Speech to text

Send a recording, such as a voice note, and get back the words spoken in it.

- **Model:** ElevenLabs Scribe v2. If it's unavailable, Whisper large v3 answers instead.
- **Price:** what the model costs, about $0.0037 a minute of audio (Whisper: $0.0015), plus 5%, from your [credit](models.md#pay-with-languid-credit).
- **Audio:** WebM, Ogg, MP4, MP3, WAV or FLAC, up to 8 MB.
- **Sign-in:** your sign-in key, as on [Services](api.md#sign-in).

## Transcribe a recording

Send the audio as base64, with its type:

```http
POST /xrpc/ai.languid.voice.transcribe
{"agent": "scout", "audio": "<base64>", "mimeType": "audio/webm"}
```

You get the words back as text:

```json
{"text": "Remind me to water the garden at six."}
```

[Usage](/usage) shows the request under the agent you named. Other errors are on [Services](api.md#error-codes).
