import {waitFor} from './chrome-driver.mjs';

export function controls(page) {
  const js = source => page.evaluate(source);
  const q = JSON.stringify;
  const selector = css => 'document.querySelector('+q(css)+')';
  return {
    text: css => js(selector(css)+'?.innerText ?? ""'),
    click: css => js(selector(css)+'.click()'),
    async choose(css,value) {
      await js('(()=>{const e='+selector(css)+';e.value='+q(value)+';e.dispatchEvent(new Event("change",{bubbles:true}))})()');
    },
    async input(css,value) {
      await js('(()=>{const e='+selector(css)+';e.value='+q(value)+';e.dispatchEvent(new Event("input",{bubbles:true}))})()');
    },
    async button(label,scope='document') {
      const find='[...'+scope+'.querySelectorAll("button")].find(e=>e.textContent.trim()==='+q(label)+'&&!e.disabled&&e.getClientRects().length)';
      await waitFor('可点击的 '+label,()=>js('Boolean('+find+')'));
      await js(find+'.click()');
    },
    contains: (css,word,timeout) => waitFor(word,()=>js('('+selector(css)+'?.innerText??"").includes('+q(word)+')'),timeout),
    async identity(role) {
      await this.click('#home');
      await this.choose('#mode','fixture');
      await this.choose('#identity',role);
      await this.choose('#scenario','verified');
      await this.contains('#bm-id',role==='A'?'20001':'20002');
    }
  };
}
