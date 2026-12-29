const mongoose = require('mongoose');

async function connectDB(uri) {
  mongoose.set('strictQuery', true);

  if (mongoose.connection.listenerCount('error') === 0) {
    mongoose.connection.on('error', (err) => {
      if (process.env.NODE_ENV !== 'test') {
        console.error('[db] MongoDB runtime error:', err.message);
      }
    });
  }

  const conn = await mongoose.connect(uri, {
    autoIndex: true,
    serverSelectionTimeoutMS: 10000,
    maxPoolSize: 10,
  });

  if (process.env.NODE_ENV !== 'test') {
    console.log(`[db] Connected to MongoDB: ${conn.connection.host}/${conn.connection.name}`);
  }

  return conn;
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
}

module.exports = { connectDB, disconnectDB };
