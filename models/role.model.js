const { DataTypes } = require('sequelize');
const db = require('../config/db');

const Role = db.define('Role', {
  name: {
    type: DataTypes.STRING(50),
    allowNull: false,
    unique: true
  },
  permissions: {
    type: DataTypes.JSON,
    allowNull: false,
    defaultValue: '[]',
    get() {
      return JSON.parse(this.getDataValue('permissions'));
    },
    set(value) {
      this.setDataValue('permissions', JSON.stringify(value));
    }
  }
}, {
  tableName: 'roles',
  timestamps: true 
});

module.exports = Role;