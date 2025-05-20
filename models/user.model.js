const { DataTypes } = require('sequelize');
const db = require('../config/db');
const bcrypt = require('bcryptjs');

const User = db.define('User', {
  id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  name: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  email: {
    type: DataTypes.STRING(100),
    allowNull: false,
    unique: true,
    validate: {
      isEmail: true
    }
  },
  password: {
    type: DataTypes.STRING(255),
    allowNull: false
  },
  status: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  createdAt: {
    type: DataTypes.DATE,
    defaultValue: DataTypes.NOW
  }
}, {
  tableName: 'Users',
  timestamps: false, // Habilita timestamps
  createdAt: 'created_at', // Usa el nombre de tu columna
  updatedAt: false, // Deshabilita updatedAt ya que no lo tienes
  hooks: {
    beforeCreate: async (user) => {
      const salt = await bcrypt.genSalt(10);
      user.password = await bcrypt.hash(user.password, salt);
    }
  }
});

// Añade esto al final de tu modelo User
User.prototype.validPassword = async function(password) {
    return await bcrypt.compare(password, this.password);
  };
  
  // Y crea un método estático para usarlo con datos raw
  User.validPassword = async function(hashedPassword, plainPassword) {
    return await bcrypt.compare(plainPassword, hashedPassword);
  };

module.exports = User;