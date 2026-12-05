// @vitest-environment jsdom
import {useState} from 'react';
import {afterEach,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,act,cleanup} from '@testing-library/react';
import {CodexChat} from '../src/app/workspace/local/codex-chat';
import {withLanguagePreferences} from './ui-language';
withLanguagePreferences('en');
const requested={filmId:'f',uid:'request-1',intent:{materialId:'m',title:'Requested',revision:1,sha256:'a'.repeat(64),operationId:'op1'}};
const settle=()=>act(async()=>{});
function harness(script:object|null, initial=false, status="ready"){
 const calls:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:string)=>{const p=new URL(input).pathname;calls.push(p);const body=p==='/v1/script-materials'?{materials:{state:'ok',writable:true,materials:[{id:'m',title:'Requested',createdAt:'t',revisions:[{n:1,sha256:'a'.repeat(64),bytes:1,createdAt:'t',available:true,source:{filmId:'f',turnIndex:0,responseLanguage:'en'}}]}],adoptions:{f:{materialId:'m',revision:1,operationId:'op1'}}}}:p.endsWith('/close')?{closed:true}:p.endsWith('/preview')?{preview:{instructions:'FIXTURE',input:'new selected script',contextId:'ctx'}}:{chat:{id:'chat',filmId:'f',status,problem:null,turns:[],script}};return new Response(JSON.stringify({companion:'dyl-film-companion',...body}),{status:200,headers:{'content-type':'application/json'}})}));
 function Host(){const [request,setRequest]=useState<typeof requested|null>(initial?requested:null);return <><button onClick={()=>setRequest(requested)}>Plan intent</button><CodexChat endpoint="http://127.0.0.1:47999" code="fixture" filmId="f" onChat={()=>{}} scriptContext onPlansChanged={()=>{}} planRequest={request} onPlanRequestConsumed={()=>setRequest(null)}/></>}
 render(<Host/>);return calls;
}
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
it('brief-only guidance retains request through explicit End then Start setup',async()=>{
 harness(null);fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();fireEvent.click(screen.getByRole('button',{name:'Plan intent'}));await settle();expect(screen.getByText(/brief only, so it cannot plan/)).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'End chat'}));await settle();expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(true);
});
it('changed start snapshot cannot remain ready to plan without a new intent',async()=>{
 harness({materialId:'m',title:'Changed',revision:2,sha256:'b'.repeat(64)},true);await settle();fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();expect(screen.getByText(/not the requested Requested/)).toBeTruthy();fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Keep this draft'}});const preview=screen.getByRole('button',{name:'Preview what will be shared'}) as HTMLButtonElement;expect(preview.disabled).toBe(true);
});
it('blocked planning also refuses the form-submit path, not only button clicks',async()=>{
 const calls=harness({materialId:'m',title:'Changed',revision:2,sha256:'b'.repeat(64)},true);await settle();fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Keep this draft'}});expect((screen.getByRole('button',{name:'Preview what will be shared'}) as HTMLButtonElement).disabled).toBe(true);const before=calls.filter(p=>p.endsWith('/preview')).length;fireEvent.submit(document.querySelector('.codex-chat-compose')!);await settle();expect(calls.filter(p=>p.endsWith('/preview')).length).toBe(before);
});

function deferredMaterialsHarness() {
  let operationId = 'op1';
  let hold = false;
  const held: (() => void)[] = [];
  const paths: string[] = [];
  const script = {materialId:'m',title:'Requested',revision:1,sha256:'a'.repeat(64)};
  vi.stubGlobal('fetch', vi.fn(async (input:string) => {
    const path = new URL(input).pathname;
    paths.push(path);
    const body = path === '/v1/script-materials'
      ? {materials:{state:'ok',writable:true,materials:[{id:'m',title:'Requested',createdAt:'t',revisions:[{n:1,sha256:script.sha256,bytes:1,createdAt:'t',available:true,source:{filmId:'f',turnIndex:0,responseLanguage:'en'}}]}],adoptions:{f:{materialId:'m',revision:1,operationId}}}}
      : {chat:{id:'chat',filmId:'f',status:'ready',problem:null,turns:[],script}};
    if (path === '/v1/script-materials' && hold) {
      hold = false;
      await new Promise<void>(resolve => held.push(resolve));
    }
    return new Response(JSON.stringify({companion:'dyl-film-companion',...body}), {status:200,headers:{'content-type':'application/json'}});
  }));
  function Host() {
    const [request,setRequest] = useState<typeof requested|null>(null);
    const [serial,setSerial] = useState(0);
    return <><button onClick={() => {setSerial(serial+1);setRequest({...requested,uid:`request-${serial+1}`});}}>Plan intent</button><CodexChat endpoint="http://127.0.0.1:47999" code="fixture" filmId="f" onChat={()=>{}} scriptContext onPlansChanged={()=>{}} planRequest={request} onPlanRequestConsumed={()=>setRequest(null)}/></>;
  }
  render(<Host/>);
  return {paths, holdNext:()=>{hold=true;}, readopt:()=>{operationId='op2';}, release:()=>held.shift()?.()};
}

it('refuses the same revision after a different adoption between setup and Start',async()=>{
  const mock=deferredMaterialsHarness();
  fireEvent.click(screen.getByRole('button',{name:'Plan intent'}));await settle();
  expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(true);
  mock.readopt();
  fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
  fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Keep draft'}});
  expect(screen.getByRole('button',{name:'Use ordinary chat'})).toBeTruthy();
  fireEvent.submit(document.querySelector('.codex-chat-compose')!);await settle();
  expect(mock.paths.some(path=>path.endsWith('/preview')||path.endsWith('/turns'))).toBe(false);
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Keep draft');
  fireEvent.click(screen.getByRole('button',{name:'End chat'}));await settle();
  expect((screen.getByRole('button',{name:'Start chat'}) as HTMLButtonElement).disabled).toBe(false);
});

it('blocks submit during validation and ignores an older validation after a newer refusal',async()=>{
  const mock=deferredMaterialsHarness();
  fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
  fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Retain text'}});
  mock.holdNext();fireEvent.click(screen.getByRole('button',{name:'Plan intent'}));await settle();
  fireEvent.submit(document.querySelector('.codex-chat-compose')!);await settle();
  expect(mock.paths.some(path=>path.endsWith('/preview'))).toBe(false);
  mock.readopt();fireEvent.click(screen.getByRole('button',{name:'Plan intent'}));await settle();
  expect(screen.getByRole('button',{name:'Use ordinary chat'})).toBeTruthy();
  mock.release();await settle();
  expect((screen.getByRole('button',{name:'Preview what will be shared'}) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Retain text');
});

it('unticking script sharing permits ordinary preview without a hidden shot-plan task',async()=>{
 harness(null,true);await settle();
 fireEvent.click(screen.getByLabelText(/Also share this film/));
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
 fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Ordinary draft'}});
 fireEvent.click(screen.getByRole('button',{name:'Preview what will be shared'}));await settle();
 const call=vi.mocked(fetch).mock.calls.find(([url])=>String(url).endsWith('/preview'));
 expect(call).toBeTruthy();expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty('task');
});

it('a pinned mismatch retains the request through explicit End and prepares the next Start',async()=>{
 const calls=harness({materialId:'other',title:'Other script',revision:2,sha256:'b'.repeat(64)},true);await settle();
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
 expect(screen.getByRole('button',{name:'Use ordinary chat'})).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'End chat'}));await settle();
 expect((screen.getByRole('button',{name:'Start chat'}) as HTMLButtonElement).disabled).toBe(false);
 expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(true);
 expect(calls.filter(path=>path.endsWith('/chats'))).toHaveLength(1);
});

it('an ended chat retains the request until explicit Close',async()=>{
 harness({materialId:'m',title:'Requested',revision:1,sha256:'a'.repeat(64)},false,'ended');
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
 fireEvent.click(screen.getByRole('button',{name:'Plan intent'}));await settle();
 expect(screen.getByText(/Close this ended chat/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:/^Close$/}));await settle();
 expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(true);
 expect((screen.getByRole('button',{name:'Start chat'}) as HTMLButtonElement).disabled).toBe(false);
});

it('ending a successfully prepared chat clears the old planning notice',async()=>{
 harness({materialId:'m',title:'Requested',revision:1,sha256:'a'.repeat(64)},true);await settle();
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
 expect(document.querySelector('[data-plan-intent-notice]')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'End chat'}));await settle();
 expect(document.querySelector('[data-plan-intent-notice]')).toBeNull();
 expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(false);
});

it('ending during a pending preview releases busy without adopting the late response',async()=>{
 harness({materialId:'m',title:'Requested',revision:1,sha256:'a'.repeat(64)});
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
 const original=fetch;
 let release: (()=>void)|undefined;
 vi.stubGlobal('fetch',vi.fn(async(input:string,init?:RequestInit)=>{
   if(new URL(input).pathname.endsWith('/preview')) await new Promise<void>(resolve=>{release=resolve;});
   return original(input,init);
 }));
 fireEvent.change(screen.getByLabelText('Message'),{target:{value:'Keep pending draft'}});
 fireEvent.click(screen.getByRole('button',{name:'Preview what will be shared'}));await settle();
 fireEvent.click(screen.getByRole('button',{name:'End chat'}));await settle();
 expect((screen.getByRole('button',{name:'Start chat'}) as HTMLButtonElement).disabled).toBe(false);
 release?.();await settle();
 expect((screen.getByRole('button',{name:'Start chat'}) as HTMLButtonElement).disabled).toBe(false);
 expect(document.querySelector('[data-preview]')).toBeNull();
});

it('opting out of sharing withdraws the request, so a failed Start does not tick sharing again',async()=>{
 harness(null,true);await settle();
 fireEvent.click(screen.getByLabelText(/Also share this film/));
 const original=fetch;
 vi.stubGlobal('fetch',vi.fn(async(input:string,init?:RequestInit)=>new URL(input).pathname.endsWith('/chats')?new Response(JSON.stringify({companion:'dyl-film-companion',error:'script-unavailable'}),{status:409,headers:{'content-type':'application/json'}}):original(input,init)));
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();await settle();
 expect((screen.getByLabelText(/Also share this film/) as HTMLInputElement).checked).toBe(false);
 expect(document.querySelector('[data-plan-intent-notice]')).toBeNull();
});

it('announces a planning refusal to assistive technology',async()=>{
 harness({materialId:'m',title:'Changed',revision:2,sha256:'b'.repeat(64)},true);await settle();
 fireEvent.click(screen.getByRole('button',{name:'Start chat'}));await settle();
 expect(document.querySelector('[data-plan-intent-notice]')?.getAttribute('role')).toBe('status');
});
