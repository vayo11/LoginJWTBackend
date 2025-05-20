const { DataTypes } = require('sequelize');
const db = require('../config/db');

const UserRole = db.define('UserRole', {}, {
  tableName: 'UserRoles',
  timestamps: false,
  underscored: true
});

module.exports = UserRole;