Build a small demo app called Trishar for small Indian shop owners.
One flow only. The owner speaks in Telugu, English or a mix.
He asks which customers have pending follow-ups. The app answers
by voice and text from a sample list of 20 customers.
Then he says set reminders for them tomorrow at 10. The app reads
back what it will do, waits for him to say yes, then saves the
reminders and says done.
Use Sarvam for speech to text and text to speech, and Claude for
understanding. If API keys are missing, the app must still start
in demo mode with text input and sample replies.
Run everything with docker compose up. Keys only in a .env file,
never in code or git. Write a README with setup steps.
Simple, clean, mobile friendly screen.
Plan first, show me the plan, then build.