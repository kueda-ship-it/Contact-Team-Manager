/**
 * 画面の上の端で、文字やボタンを置けない高さ（px）。
 * iPhone のホーム画面から開いたときだけ、時計の帯と iOS のぼかしの分が入る（styles/ios-top.css の --top-clear）。
 * CSS の値は env() を含み、そのままでは数にならないので、見出しの上の余白に解決された値を読む。
 */
export function topClear(): number {
    const header = document.querySelector('header');
    return header ? parseFloat(getComputedStyle(header).paddingTop) || 0 : 0;
}
