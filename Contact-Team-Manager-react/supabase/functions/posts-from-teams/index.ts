// Teams から Contact への投稿は使われていないため、受け付けを止めた（2026-12-29）。
// 再開するときは、前の版（git の履歴）に呼び出し元の確認を足してから置く。
Deno.serve(() =>
  new Response(JSON.stringify({ error: 'この受け口は停止しています' }), {
    status: 410,
    headers: { 'Content-Type': 'application/json' },
  }))
