const { createClient } = require('redis');

// Crear el cliente Redis
const clientredis = createClient({
    url: process.env.REDIS_URL,
    socket: {
        connectTimeout: 60000,
        timeout: 60000
    }
});

// Variable para controlar el estado de conexión
let isConnected = false;

// Manejar eventos
clientredis.on('error', (err) => {
    console.log('Redis Client Error:', err);
    isConnected = false;
});

clientredis.on('connect', () => {
    console.log('Conectando a Redis Cloud...');
});

clientredis.on('ready', () => {
    console.log('Conectado a Redis Cloud ✓');
    isConnected = true;
});

clientredis.on('end', () => {
    console.log('Desconectado de Redis');
    isConnected = false;
});

// Función para conectar
const connectRedis = async () => {
    try {
        if (!clientredis.isOpen && !isConnected) {
            await clientredis.connect();
            console.log('✅ Conexión a Redis establecida');
            
            // Probar la conexión
            await clientredis.set('test_connection', 'success', {
                EX: 60 // Expira en 60 segundos
            });
            const testResult = await clientredis.get('test_connection');
            console.log('✅ Test de conexión:', testResult);
        }
    } catch (error) {
        console.error('❌ Error al conectar con Redis:', error.message);
        throw error;
    }
};

// Función para verificar conexión
const checkConnection = async () => {
    if (!clientredis.isOpen || !isConnected) {
        await connectRedis();
    }
    return clientredis;
};

module.exports = { clientredis, connectRedis, checkConnection, isConnected };