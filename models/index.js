const db = require('../config/db');
const User = require('./user.model');
const Role = require('./role.model');
const UserRole = require('./userRole.model');

// Definir las asociaciones
User.belongsToMany(Role, {
  through: UserRole,
  foreignKey: 'user_id',
  otherKey: 'role_id'
});

Role.belongsToMany(User, {
  through: UserRole,
  foreignKey: 'role_id',
  otherKey: 'user_id'
});

// Sincronizar modelos
db.sync()
  .then(() => console.log('Tablas sincronizadas'))
  .catch(err => console.error('Error al sincronizar tablas:', err));
// Exportar los modelos con asociaciones
module.exports = {
  sequelize: db,
  User,
  Role,
  UserRole
};