import { TokenBucket } from "../lib/tokenBucket.js";

// Corre con `gjs -m extension/tests/tokenBucket.test.js`. Reloj simulado en ms.

const failures = [];
const check = (cond, msg) => {
  if (!cond) failures.push(msg);
};

function make() {
  const state = { now: 5_000 };
  const bucket = new TokenBucket({ capacity: 10, perSecond: 2, clock: () => state.now });
  return { state, bucket };
}

// Ráfaga: diez seguidas pasan, la undécima no.
{
  const { bucket } = make();
  let taken = 0;
  for (let i = 0; i < 11; i++) if (bucket.take()) taken++;
  check(taken === 10, `ráfaga de 10 y no más (pasaron ${taken})`);
}

// Ritmo sostenido: vacío, recupera 2 fichas por segundo.
{
  const { state, bucket } = make();
  for (let i = 0; i < 10; i++) bucket.take();
  state.now += 499;
  check(bucket.take() === false, "a los 499 ms aún no hay ficha");
  state.now += 1;
  check(bucket.take() === true, "a los 500 ms hay una ficha");
  check(bucket.take() === false, "y solo una");
}

// La recarga no pasa de la capacidad aunque pase mucho tiempo.
{
  const { state, bucket } = make();
  state.now += 3_600_000;
  let taken = 0;
  for (let i = 0; i < 20; i++) if (bucket.take()) taken++;
  check(taken === 10, `tras una hora la ráfaga sigue siendo de 10 (pasaron ${taken})`);
}

// Varias fichas de una vez: o todas o ninguna.
{
  const { bucket } = make();
  check(bucket.take(11) === false, "pedir 11 de golpe falla");
  check(bucket.take(10) === true, "y no gastó ninguna: 10 de golpe pasan");
}

// Un reloj que retrocede no regala fichas.
{
  const { state, bucket } = make();
  for (let i = 0; i < 10; i++) bucket.take();
  state.now -= 10_000;
  check(bucket.take() === false, "un retroceso del reloj no recarga");
}

if (failures.length) {
  printerr(failures.join("\n"));
  imports.system.exit(1);
}
