(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.createTeamUpOfflineStore = factory;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createTeamUpOfflineStore(options) {
  'use strict';

  const key = options.key;
  const clone = function (value) { return JSON.parse(JSON.stringify(value)); };
  const storageError = function (message) {
    const error = new Error(message);
    error.code = 'LOCAL_STORAGE_UNAVAILABLE';
    return error;
  };
  let data = options.createSeed();
  let readError = null;

  function refresh() {
    try {
      const raw = options.getStorage().getItem(key);
      if (raw !== null) {
        const saved = JSON.parse(raw);
        if (!saved || !Array.isArray(saved.users) || !Array.isArray(saved.teams) || !Array.isArray(saved.applications)) {
          throw new Error('本地数据格式不正确');
        }
        data = saved;
      }
      readError = null;
      return raw;
    } catch (error) {
      console.warn('[TeamUp] 无法读取本地演示数据', error);
      readError = storageError('无法读取已有的本地数据，已暂停保存以保护数据。');
    }
  }

  function transact(change) {
    const save = function () {
      const before = refresh();
      if (readError) throw readError;
      const next = clone(data);
      const result = change(next);
      try {
        const storage = options.getStorage();
        if (storage.getItem(key) !== before) {
          throw storageError('另一个页面刚更新了数据，请重试。');
        }
        storage.setItem(key, JSON.stringify(next));
      } catch (error) {
        if (error.code === 'LOCAL_STORAGE_UNAVAILABLE') throw error;
        throw storageError('本地保存失败，请检查浏览器存储权限或可用空间后重试。');
      }
      data = next;
      return result;
    };
    return options.locks ? options.locks.request(key, save) : save();
  }

  function conflict(message) {
    const error = new Error(message);
    error.code = 'COMPETITION_ROLE_CONFLICT';
    return error;
  }

  function checkApplicationSlot(next, application, approving) {
    const team = next.teams.find(item => item.id === application.team_id && !item.dissolved_at);
    if (!team) throw conflict('队伍已解散或不存在');
    const teams = next.teams.filter(item => item.competition_id === team.competition_id && !item.dissolved_at);
    const teamIds = new Set(teams.map(item => item.id));
    const existing = next.applications.filter(item => item.applicant_id === application.applicant_id && teamIds.has(item.team_id));
    if (teams.some(item => item.captain_id === application.applicant_id) ||
        existing.some(item => item.id !== application.id && item.status === 'approved')) {
      throw conflict('申请人已在本场比赛担任队长或加入队伍');
    }
    if (!approving && existing.some(item => item.team_id === team.id && !['withdrawn', 'voided'].includes(item.status))) {
      throw conflict('已经投递过这支队伍');
    }
    const taken = next.applications.filter(item => item.team_id === team.id && item.status === 'approved').length;
    if (taken >= Number(team.recruit_count)) throw conflict('队伍已满员');
    return teamIds;
  }

  return {
    dissolveTeam: function (teamId, captainId) {
      return transact(function (next) {
        const team = next.teams.find(row => row.id === teamId && row.captain_id === captainId && !row.dissolved_at);
        const applications = next.applications.filter(app => app.team_id === teamId);
        if (!team || applications.some(app => app.status === 'approved')) {
          const error = new Error('只能解散自己发布且尚无队员的队伍');
          error.code = 'COMPETITION_ROLE_CONFLICT';
          throw error;
        }
        team.dissolved_at = new Date().toISOString();
        for (const app of applications) {
          if (app.status === 'pending' || app.status === 'asking') {
            app.status = 'voided';
            app.void_reason = '队伍已解散';
            app.responded_at = team.dissolved_at;
          }
        }
      });
    },
    createTeam: function (payload) {
      return transact(function (next) {
        const teamIds = new Set(next.teams.filter(team => String(team.competition_id || team.competitionId) === String(payload.competition_id)).map(team => String(team.id)));
        const ownApplications = next.applications.filter(app => teamIds.has(String(app.team_id)) && String(app.applicant_id) === String(payload.captain_id));
        if (ownApplications.some(app => app.status === 'approved')) {
          const error = new Error('你已加入本比赛的队伍，不能再建队');
          error.code = 'COMPETITION_ROLE_CONFLICT';
          throw error;
        }
        const now = new Date().toISOString();
        next.teams.push(Object.assign({ id: 'team_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7), created_at: now }, payload));
        ownApplications.forEach(function (app) {
          if (app.status === 'pending' || app.status === 'asking') {
            app.status = 'voided';
            app.responded_at = now;
          }
        });
      });
    },
    from: function (table) {
      let operation = 'select';
      let filters = [];
      let payload = null;
      let wantsSingle = false;
      let wantsMaybeSingle = false;
      let returning = false;
      const query = {
        select: function () { if (operation !== 'select') returning = true; return query; },
        insert: function (rows) { operation = 'insert'; payload = rows; return query; },
        update: function (patch) { operation = 'update'; payload = patch; return query; },
        eq: function (column, value) { filters.push([column, value]); return query; },
        single: function () { wantsSingle = true; return query; },
        maybeSingle: function () { wantsMaybeSingle = true; return query; },
        then: async function (resolve) {
          try {
            const matches = function (row) {
              return filters.every(function (filter) { return String(row[filter[0]]) === String(filter[1]); });
            };
            if (operation === 'select') {
              refresh();
              const selected = (data[table] || []).filter(matches).map(clone);
              if (wantsSingle) resolve({ data: selected[0] || null, error: selected[0] ? null : { message: 'not found' } });
              else if (wantsMaybeSingle) resolve({ data: selected[0] || null, error: null });
              else resolve({ data: selected, error: null });
              return;
            }
            const result = await transact(function (next) {
              if (!next[table]) next[table] = [];
              if (operation === 'insert') {
                const inserted = (Array.isArray(payload) ? payload : [payload]).map(function (item) {
                  const row = clone(item);
                  if (table === 'applications') checkApplicationSlot(next, row, false);
                  if (!row.id) row.id = table + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
                  if (!row.created_at) row.created_at = new Date().toISOString();
                  next[table].push(row);
                  return clone(row);
                });
                return { data: returning ? (wantsSingle ? inserted[0] : inserted) : null, error: null };
              }
              if (operation === 'update') {
                const rows = next[table].filter(matches);
                if (!rows.length && table === 'applications') {
                  const error = new Error('申请状态已更新，请刷新后重试');
                  error.code = 'COMPETITION_ROLE_CONFLICT';
                  throw error;
                }
                rows.forEach(function (row) {
                  if (table === 'applications' && ['voided', 'withdrawn'].includes(row.status)) {
                    const error = new Error('这条申请已结束');
                    error.code = 'COMPETITION_ROLE_CONFLICT';
                    throw error;
                  }
                  if (table === 'applications' && payload.status === 'approved') {
                    const sameCompetition = checkApplicationSlot(next, row, true);
                    for (const other of next.applications) {
                      if (other.id !== row.id && other.applicant_id === row.applicant_id &&
                          sameCompetition.has(other.team_id) && ['pending', 'asking'].includes(other.status)) {
                        other.status = 'voided';
                        other.void_reason = '已加入本场比赛的其他队伍';
                      }
                    }
                  }
                  Object.keys(payload || {}).forEach(function (key) { row[key] = clone(payload[key]); });
                });
                return { data: null, error: null };
              }
              throw new Error('unsupported operation');
            });
            resolve(result);
          } catch (error) {
            console.error('[TeamUp] 本地数据操作失败', error);
            resolve({ data: null, error: error });
          }
        }
      };
      return query;
    }
  };
});
