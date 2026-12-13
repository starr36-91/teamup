// Browser smoke test: node tests/browser-flow.cjs [path-to-chrome-or-edge]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const browserPath = process.argv[2] || (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'chromium');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const server = http.createServer((req, res) => {
    const files = { '/': 'index.html', '/src/offline-store.js': 'src/offline-store.js', '/assets/teamup-trophy.png': 'assets/teamup-trophy.png' };
    const name = files[req.url];
    if (!name) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', name.endsWith('.png') ? 'image/png' : name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
    fs.createReadStream(path.join(root, name)).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'teamup-test-'));
  const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let socket;
  try {
    let debugPort;
    for (let i = 0; i < 100 && !debugPort; i++) {
      try { debugPort = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch (_) { await pause(100); }
    }
    if (!debugPort) throw new Error('浏览器未能启动，请提供 Chrome 或 Edge 可执行文件路径');
    const pages = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
    socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    let id = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !pending.has(msg.id)) return;
      const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); socket.send(JSON.stringify({ id: next, method, params })); });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const waitFor = async expression => {
      for (let i = 0; i < 100; i++) { try { if (await evaluate(expression)) return; } catch (_) {} await pause(100); }
      throw new Error('等待页面超时: ' + expression);
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
    await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/' });
    await waitFor("document.querySelector('#auth-form') && typeof createTeamUpOfflineStore === 'function'");
    await evaluate(`(async () => {
      document.querySelector('#auth-name').value = '测试队长';
      document.querySelector('#auth-student-id').value = '2023999001';
      document.querySelector('#auth-phone').value = '13800009991';
      document.querySelector('#auth-major').value = '计算机科学与技术';
      await handleAuthSubmit({ preventDefault() {}, currentTarget: document.querySelector('#auth-form') });
    })()`);
    assert.equal(await evaluate("document.querySelectorAll('input[name=auth-role]').length"), 0);
    assert.equal(await evaluate("fetch('/assets/teamup-trophy.png').then(response => response.ok)"), true);
    assert.equal(await evaluate("document.querySelectorAll('[data-action=open-category]').length"), 4);
    for (const category of ['综合类', '计算机类', '电子信息类', '经管类']) {
      await evaluate(`Array.from(document.querySelectorAll('[data-action=open-category]')).find(button => button.dataset.id === ${JSON.stringify(category)}).click()`);
      await waitFor("document.querySelectorAll('[data-action=open-competition]').length === 3");
      assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-action=open-competition]')).every(button => getCompetition(button.dataset.id).category === state.competitionCategory)"), true);
      await evaluate("document.querySelector('[data-action=open-competition]').click()");
      await waitFor("document.querySelector('#main-content').textContent.includes('队伍列表')");
      if (category === '电子信息类') {
        assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(await evaluate("document.querySelector('.event-detail-hero h1').textContent"), '全国大学生电子设计竞赛');
        assert.match(await evaluate("document.querySelector('.recruit-details').textContent"), /前端/);
        assert.match(await evaluate("document.querySelector('#main-content').textContent"), /极光智能车队/);
        assert.match(await evaluate("document.querySelector('#main-content').textContent"), /我的参赛状态/);
        await evaluate("document.querySelector('#vacancy-filter').click()");
        await waitFor("state.vacancyOnly && document.querySelector('#vacancy-filter').checked");
        await evaluate("const skillFilter = document.querySelector('#skill-filter'); skillFilter.selectedIndex = 1; skillFilter.dispatchEvent(new Event('change', { bubbles: true }))");
        await waitFor("state.recruitSkill && document.querySelector('#skill-filter').value === state.recruitSkill");
        assert.match(await evaluate("document.querySelector('#main-content').textContent"), /极光智能车队/);
      }
      await evaluate("document.querySelector('[data-action=back-competition]').click()");
      await waitFor("document.querySelectorAll('[data-action=open-competition]').length === 3");
      await evaluate("document.querySelector('[data-action=back-categories]').click()");
      await waitFor("document.querySelectorAll('[data-action=open-category]').length === 4");
    }
    await evaluate(`saveTeamEditor(null, { competitionId: 'c2', name: '回归测试队', intro: '课程项目测试队伍', needText: '寻找前端队友', lookingFor: ['前端'], recruitCount: 2 })`);
    const teamId = await evaluate("db.teams.find(t => t.name === '回归测试队').id");
    assert.ok(teamId);
    await evaluate("localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023000002'})); location.reload()");
    await waitFor("window.currentUser && window.currentUser.studentId === '2023000002' && db.teams.length > 0");
    await evaluate("beginCardEdit('edit')");
    await waitFor("document.querySelector('[data-card-field=\"self-intro\"]')");
    await evaluate(`document.querySelector('[data-card-field="self-intro"]').value = '我擅长前端页面和设计，愿意和队友共同完成课程项目。'; saveCard()`);
    assert.match(await evaluate('db.profile.card.selfIntro'), /课程项目/);
    await evaluate(`createApplication(getTeam(${JSON.stringify(teamId)}))`);
    await evaluate("createApplication(getTeam('team_demo_2'))");
    assert.equal(await evaluate(`db.applications.filter(a => a.teamId === ${JSON.stringify(teamId)} && a.applicantId === window.currentUser.id).length`), 1);
    await evaluate("localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023999001'})); location.reload()");
    await waitFor("window.currentUser && window.currentUser.studentId === '2023999001' && db.teams.some(t => t.name === '回归测试队')");
    const applicationId = await evaluate(`db.applications.find(a => a.teamId === ${JSON.stringify(teamId)}).id`);
    await evaluate(`followUpApplication(getApplication(${JSON.stringify(applicationId)}), '这周能先做一个小任务试试吗')`);
    assert.equal(await evaluate(`getApplication(${JSON.stringify(applicationId)}).status`), 'asking');
    await evaluate("localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023000002'})); location.reload()");
    await waitFor("window.currentUser && window.currentUser.studentId === '2023000002' && db.applications.length > 0");
    await evaluate(`prepareReplyModal(${JSON.stringify(applicationId)})`);
    await evaluate(`(() => { const input = document.querySelector('#reply-text'); input.value = '可以，我这周能投入时间。'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#reply-submit').click(); })()`);
    await waitFor(`getApplication(${JSON.stringify(applicationId)}).status === 'pending'`);
    await evaluate("localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023999001'})); location.reload()");
    await waitFor("window.currentUser && window.currentUser.studentId === '2023999001' && db.applications.length > 0");
    await evaluate(`approveApplication(getApplication(${JSON.stringify(applicationId)}), getTeam(${JSON.stringify(teamId)}))`);
    assert.equal(await evaluate(`getApplication(${JSON.stringify(applicationId)}).status`), 'approved');
    assert.equal(await evaluate("db.applications.find(a => a.teamId === 'team_demo_2' && a.applicantId === 'user_demo_zhang').status"), 'voided');
    assert.equal(await evaluate(`memberCountOf(getTeam(${JSON.stringify(teamId)}))`), 2);
    await evaluate("localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023000002'})); location.reload()");
    await waitFor("window.currentUser?.studentId === '2023000002' && db.teams.length > 0");
    await evaluate(`saveTeamEditor(null, { competitionId: 'c2', name: '不允许建队', intro: '测试', needText: '测试', recruitCount: 1 })`);
    assert.equal(await evaluate("captainsCompetition('c2')"), false);
    assert.match(await evaluate("document.querySelector('#toast-root').textContent"), /已加入本比赛/);
    await evaluate(`saveTeamEditor(null, { competitionId: 'c1', name: '跨比赛建队', intro: '测试', needText: '测试', recruitCount: 1 })`);
    assert.equal(await evaluate("captainsCompetition('c1')"), true);
    assert.equal(await evaluate("getApplication('app_demo_1').status"), 'voided');
    assert.equal(await evaluate(`getApplication(${JSON.stringify(applicationId)}).status`), 'approved');
    await evaluate("createApplication(getTeam('team_demo_1'))");
    assert.match(await evaluate("document.querySelector('#toast-root').textContent"), /已是本场比赛的队长/);
    await evaluate("Array.from(document.querySelectorAll('[data-action=dissolve-team]'))[0].click()");
    await waitFor("document.querySelector('#modal-confirm-btn')");
    await evaluate("document.querySelector('#modal-confirm-btn').click()");
    await waitFor("!captainsCompetition('c1')");
    assert.equal(await evaluate("getApplication('app_demo_1').status"), 'voided');
    await evaluate("switchTab('profile')");
    await waitFor("document.querySelector('#competition-archive-title')");
    const archive = await evaluate("document.querySelector('#competition-archive-title').parentElement.textContent");
    assert.match(archive, /跨比赛建队.*队长.*已解散/);
    assert.match(archive, /回归测试队.*队员.*已入队/);
    assert.doesNotMatch(archive, /极光智能车队|星火创新小队/);
    await evaluate("createApplication(getTeam('team_demo_1'))");
    assert.equal(await evaluate("db.applications.filter(a => a.teamId === 'team_demo_1' && a.applicantId === currentApplicantId() && a.status === 'pending').length"), 1);
    const withdrawalId = await evaluate("db.applications.find(a => a.teamId === 'team_demo_1' && a.applicantId === currentApplicantId() && a.status === 'pending').id");
    await evaluate(`document.querySelector('[data-action="toggle-app"][data-id="${withdrawalId}"]').click()`);
    await waitFor("document.querySelector('[data-action=withdraw-application]')");
    await evaluate("document.querySelector('[data-action=withdraw-application]').click(); document.querySelector('#modal-confirm-btn').click()");
    await waitFor(`getApplication(${JSON.stringify(withdrawalId)}).status === 'withdrawn'`);
    await evaluate("localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023999001'})); location.reload()");
    await waitFor("window.currentUser?.studentId === '2023999001' && getApplication('app_demo_1')?.status === 'voided'");
    await evaluate(`kickMember(getApplication(${JSON.stringify(applicationId)}), getTeam(${JSON.stringify(teamId)}))`);
    assert.equal(await evaluate(`getApplication(${JSON.stringify(applicationId)}).status`), 'rejected');
    assert.equal(await evaluate(`memberCountOf(getTeam(${JSON.stringify(teamId)}))`), 1);
    await evaluate("window.secondTeamUp = window.open(location.href, '_blank'); Boolean(window.secondTeamUp)");
    await waitFor("window.secondTeamUp?.currentUser && window.secondTeamUp.eval('db.teams.length') > 0");
    await evaluate(`Promise.all([
      saveTeamEditor(null, { competitionId: 'c4', name: '标签页甲', intro: '测试', needText: '测试', recruitCount: 1 }),
      secondTeamUp.saveTeamEditor(null, { competitionId: 'c4', name: '标签页乙', intro: '测试', needText: '测试', recruitCount: 1 })
    ])`);
    await waitFor("db.teams.some(t => t.name === '标签页甲') && db.teams.some(t => t.name === '标签页乙')");
    await waitFor("secondTeamUp.eval(\"db.teams.some(t => t.name === '标签页甲') && db.teams.some(t => t.name === '标签页乙')\")");
    await evaluate("secondTeamUp.localStorage.setItem('teamup_user_session', JSON.stringify({studentId:'2023000002'})); secondTeamUp.location.reload()");
    await waitFor("secondTeamUp.currentUser?.studentId === '2023000002' && secondTeamUp.eval('db.teams.length') > 0");
    await evaluate("secondTeamUp.eval(\"createApplication(db.teams.find(t => t.name === '标签页甲'))\")");
    await waitFor("db.applications.some(a => a.teamName === '标签页甲' && a.status === 'pending')");
    const sharedApplication = await evaluate("db.applications.find(a => a.teamName === '标签页甲').id");
    await evaluate(`approveApplication(getApplication(${JSON.stringify(sharedApplication)}), db.teams.find(t => t.name === '标签页甲'))`);
    await waitFor(`secondTeamUp.eval(${JSON.stringify(`getApplication(${JSON.stringify(sharedApplication)}).status === 'approved'`)})`);
    const staleWrite = await evaluate(`secondTeamUp.eval(${JSON.stringify(`(async () => (await localClient.from('applications').update({status:'withdrawn'}).eq('id', ${JSON.stringify(sharedApplication)}).eq('status','pending')).error.code)()`)})`);
    assert.equal(staleWrite, 'COMPETITION_ROLE_CONFLICT');
    await evaluate("secondTeamUp.close()");
    await evaluate(`Storage.prototype.setItem = function () { throw new Error('storage blocked'); }`);
    await evaluate(`saveTeamEditor(null, { competitionId: 'c2', name: '不应保存的队伍', intro: '测试', needText: '测试', recruitCount: 1 })`);
    assert.equal(await evaluate("db.teams.some(t => t.name === '不应保存的队伍')"), false);
    assert.match(await evaluate("document.querySelector('#toast-root').textContent"), /本地保存失败/);
    console.log('浏览器回归通过：登录、建队、编辑优势卡、投递、追问、回复、接收、移出、刷新恢复和保存失败提示');
  } finally {
    if (socket) socket.close();
    browser.kill();
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
