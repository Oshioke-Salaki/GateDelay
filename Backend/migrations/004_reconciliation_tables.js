const { DataTypes } = require('sequelize');

module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.createTable(
        'reconciliation_runs',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
            allowNull: false,
          },
          run_id: {
            type: DataTypes.STRING(128),
            allowNull: false,
            unique: true,
          },
          source: {
            type: DataTypes.STRING(128),
            allowNull: false,
          },
          status: {
            type: DataTypes.STRING(32),
            allowNull: false,
            defaultValue: 'pending',
          },
          started_at: {
            type: DataTypes.DATE,
            allowNull: true,
          },
          completed_at: {
            type: DataTypes.DATE,
            allowNull: true,
          },
          summary: {
            type: DataTypes.JSONB,
            allowNull: true,
          },
          metadata: {
            type: DataTypes.JSONB,
            allowNull: true,
          },
          created_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          updated_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction }
      );

      await queryInterface.createTable(
        'reconciliation_snapshots',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
            allowNull: false,
          },
          run_id: {
            type: DataTypes.UUID,
            allowNull: false,
            references: {
              model: 'reconciliation_runs',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          source: {
            type: DataTypes.STRING(128),
            allowNull: false,
          },
          snapshot_key: {
            type: DataTypes.STRING(256),
            allowNull: false,
          },
          payload: {
            type: DataTypes.JSONB,
            allowNull: false,
          },
          checksum: {
            type: DataTypes.STRING(128),
            allowNull: true,
          },
          captured_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          created_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          updated_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction }
      );

      await queryInterface.createTable(
        'reconciliation_discrepancies',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
            allowNull: false,
          },
          run_id: {
            type: DataTypes.UUID,
            allowNull: false,
            references: {
              model: 'reconciliation_runs',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          snapshot_id: {
            type: DataTypes.UUID,
            allowNull: true,
            references: {
              model: 'reconciliation_snapshots',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          discrepancy_key: {
            type: DataTypes.STRING(256),
            allowNull: false,
          },
          entity_type: {
            type: DataTypes.STRING(128),
            allowNull: true,
          },
          entity_id: {
            type: DataTypes.STRING(256),
            allowNull: true,
          },
          severity: {
            type: DataTypes.STRING(32),
            allowNull: false,
            defaultValue: 'medium',
          },
          status: {
            type: DataTypes.STRING(32),
            allowNull: false,
            defaultValue: 'open',
          },
          expected: {
            type: DataTypes.JSONB,
            allowNull: true,
          },
          actual: {
            type: DataTypes.JSONB,
            allowNull: true,
          },
          details: {
            type: DataTypes.JSONB,
            allowNull: true,
          },
          detected_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          resolved_at: {
            type: DataTypes.DATE,
            allowNull: true,
          },
          created_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          updated_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction }
      );

      await queryInterface.createTable(
        'reconciliation_decisions',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
            allowNull: false,
          },
          run_id: {
            type: DataTypes.UUID,
            allowNull: false,
            references: {
              model: 'reconciliation_runs',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          discrepancy_id: {
            type: DataTypes.UUID,
            allowNull: false,
            references: {
              model: 'reconciliation_discrepancies',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          operator_id: {
            type: DataTypes.STRING(128),
            allowNull: true,
          },
          decision: {
            type: DataTypes.STRING(64),
            allowNull: false,
          },
          rationale: {
            type: DataTypes.TEXT,
            allowNull: true,
          },
          metadata: {
            type: DataTypes.JSONB,
            allowNull: true,
          },
          decided_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          created_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          updated_at: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction }
      );

      await queryInterface.addIndex('reconciliation_runs', ['source', 'status'], {
        name: 'idx_reconciliation_runs_source_status',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_runs', ['created_at'], {
        name: 'idx_reconciliation_runs_created_at',
        transaction,
      });

      await queryInterface.addIndex('reconciliation_snapshots', ['run_id'], {
        name: 'idx_reconciliation_snapshots_run_id',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_snapshots', ['source', 'snapshot_key'], {
        name: 'idx_reconciliation_snapshots_source_key',
        transaction,
      });

      await queryInterface.addIndex('reconciliation_discrepancies', ['run_id'], {
        name: 'idx_reconciliation_discrepancies_run_id',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_discrepancies', ['snapshot_id'], {
        name: 'idx_reconciliation_discrepancies_snapshot_id',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_discrepancies', ['status', 'severity'], {
        name: 'idx_reconciliation_discrepancies_status_severity',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_discrepancies', ['discrepancy_key'], {
        name: 'idx_reconciliation_discrepancies_key',
        transaction,
      });

      await queryInterface.addIndex('reconciliation_decisions', ['run_id'], {
        name: 'idx_reconciliation_decisions_run_id',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_decisions', ['discrepancy_id'], {
        name: 'idx_reconciliation_decisions_discrepancy_id',
        transaction,
      });
      await queryInterface.addIndex('reconciliation_decisions', ['operator_id'], {
        name: 'idx_reconciliation_decisions_operator_id',
        transaction,
      });

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.dropTable('reconciliation_decisions', { transaction });
      await queryInterface.dropTable('reconciliation_discrepancies', { transaction });
      await queryInterface.dropTable('reconciliation_snapshots', { transaction });
      await queryInterface.dropTable('reconciliation_runs', { transaction });

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};