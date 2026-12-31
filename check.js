// A silent clock uses the same control path as the two video players.
// It never calls a media provider or asks for a microphone.
export function checkPlayer(slot, onChange, onFinish, host) {
  let base=0, time=0, playing=false, timer;
  const seconds=()=>Math.min(60,base+(playing ? (performance.now()-time)/1000 : 0));
  const snapshot=()=>({playing,seconds:seconds()});
  const panel=document.createElement('div');
  panel.className='clockDemo';
  panel.innerHTML='<span>同期テスト・無音</span><strong></strong><input type="range" aria-label="テストの再生位置" min="0" max="60" step="0.1"><button type="button" class="primary">再生</button>';
  const [label,number,slider,button]=panel.children;
  if (!host) {button.hidden=true;slider.disabled=true;label.textContent='ホストと同期中・無音';}
  function draw() {
    const sec=seconds();
    number.textContent=String(Math.floor(sec/60)).padStart(2,'0')+':'+(sec%60).toFixed(1).padStart(4,'0');
    if (!slider.matches(':active')) slider.value=sec;
    button.textContent=playing?'一時停止':'再生';
    if (sec>=60 && playing) {playing=false;base=60;onFinish();}
  }
  function apply(pos) {
    time=performance.now();base=pos.seconds;playing=pos.playing;draw();
  }
  button.onclick=()=>{apply({playing:!playing,seconds:seconds()>=60?0:seconds()});onChange(snapshot());};
  slider.onchange=()=>{apply({playing,seconds:Number(slider.value)});onChange(snapshot());};
  return {
    load(){slot.replaceChildren(panel);draw();timer=setInterval(draw,100);},
    apply,snapshot,destroy(){clearInterval(timer);slot.replaceChildren();}
  };
}
