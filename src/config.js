try {
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile()
  }
} catch (e) {
  // Ignore error if .env doesn't exist (e.g., in production/Railway)
}
