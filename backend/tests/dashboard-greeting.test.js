const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('dashboard greets the authenticated user in the business time zone', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../frontend/js/app.js'), 'utf8');
  const context = vm.createContext({ ESTABLISHMENT_CONFIG: { timeZone: 'America/Cancun' } });
  vm.runInContext(source.slice(source.indexOf('function getDashboardGreeting('), source.indexOf('function refreshDashboardGreeting(')), context);
  for (const [time, expected, rol] of [
    ['06:00', 'buenas noches', 'Administrador'],
    ['13:00', 'buenos días', 'Administrador'],
    ['19:00', 'buenas tardes', 'Técnico'],
    ['02:00', 'buenas noches', 'Recepcionista']
  ]) {
    const user = { nombre: 'Alex', rol };
    assert.equal(context.getDashboardGreeting(user, new Date(`2026-12-09T${time}:00Z`)), `Hola, ${expected}, Alex`);
  }
  assert.equal(context.getDashboardGreeting(null), '');
});
