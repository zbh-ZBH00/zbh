import { createServer } from 'node:http';
import type { Task } from '../src/domain.js';

export interface FixtureState { mode: 'ticket' | 'waitlist'; submitted: number; status: 'clear' | 'payment' | 'waitlisted' | 'complete'; price: number; hidePrice: boolean; verification: boolean; wrongRoute: boolean; }
const html = (s: string) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body>${s}</body></html>`;
export async function fixture(task: Task) {
  const state: FixtureState = { mode: 'ticket', submitted: 0, status: 'clear', price: 200, hidePrice: false, verification: false, wrongRoute: false };
  const j = JSON.stringify;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (path === '/fixture/submit') { state.submitted++; state.status = 'payment'; res.end('ok'); return; }
    if (state.verification) { res.end(html('<div id="slide_passcode">请完成验证</div>')); return; }
    if (path === '/otn/leftTicket/query') { res.end('{}'); return; }
    if (path === '/otn/view/passengers.html') { res.end(html(`<div id="content_list">${task.passengers.map(n => `<div class="name-yichu" title="${n}">${n}</div>`).join('')}</div>`)); return; }
    if (path === '/otn/view/train_order.html') {
      const pending = state.status === 'payment' && state.mode === 'ticket' ? '待支付 立即支付' : '您没有未完成订单哦～';
      const paid = state.status === 'complete' ? `<div class="order-item">${task.date} ${task.from} ${task.to} G101 ${task.passengers.join(' ')} 已出票</div>` : '您没有未出行订单哦～';
      res.end(html(`<a onclick="not_complete.style.display='block';not_travel.style.display='none'">未完成订单</a><a onclick="not_travel.style.display='block';not_complete.style.display='none'">未出行订单</a><div id="not_complete">${pending}</div><div id="not_travel" style="display:none">${paid}</div>`)); return;
    }
    if (path === '/otn/view/lineUp_order.html') {
      const pending = state.status === 'payment' && state.mode === 'waitlist' ? '待支付 去支付' : '您没有待支付订单';
      const active = state.status === 'waitlisted' ? `<div class="order-item">${task.date} ${task.from} ${task.to} G101 ${task.passengers.join(' ')} 待兑现</div>` : '您没有待兑现订单';
      res.end(html(`<div id="J-order-payment">${pending}</div><a onclick="document.getElementById('J-order-check').style.display='block'">待兑现订单</a><div id="J-order-check" style="display:none">${active}</div>`)); return;
    }
    if (path === '/otn/leftTicket/init') {
      res.end(html(`<input id="fromStationText" onblur="fromStation.value='VNP'"><input id="fromStation" type="hidden"><input id="toStationText" onblur="toStation.value='AOH'"><input id="toStation" type="hidden"><div id="panel_cities"><span>北京南</span><span>上海虹桥</span></div><input id="train_date"><input id="autoSubmit" type="checkbox"><input id="partSubmit" type="checkbox"><a id="query_ticket" onclick="fetch('/otn/leftTicket/query').then(()=>queryLeftTable.innerHTML=queryLeftTable.innerHTML)">查询</a><table><tbody id="queryLeftTable"><tr id="ticket_test_1_2"><td><a class="number">G101</a><div class="cdz"><strong title="${task.from}">${task.from}</strong><strong title="${task.to}">${task.to}</strong></div></td><td id="ZE_test" onclick="if(this.innerText==='候补'){document.querySelector('.cart-tlist').innerHTML='<li>G101 二等座</li>'}">${state.mode === 'ticket' ? '有' : '候补'}</td><td><a href="/otn/confirmPassenger/initDc">预订</a></td></tr></tbody></table><ul class="cart-tlist"></ul><a id="hbSubmit" href="/otn/view/lineUp_toPay.html">添加乘客</a>`)); return;
    }
    if (path === '/otn/confirmPassenger/initDc') {
      const from = state.wrongRoute ? '北京' : task.from;
      res.end(html(`<div id="ticket_tit_id">${task.date} G101次 ${from}站 → ${task.to}站</div><ul id="normal_passenger_id">${task.passengers.map((n,i) => `<li><label><input type="checkbox" value="${i}" onchange="render()">${n}</label></li>`).join('')}</ul><div id="passengerForm"></div>${state.hidePrice ? '' : `<div id="total_price">¥${state.price}</div>`}<a id="submitOrder_id" onclick="document.getElementById('confirmation').style.display='block'">提交订单</a><div id="confirmation" style="display:none"><div id="check_ticketInfo_id">${task.passengers.join(' ')} 成人票 二等座</div><a id="qr_submit_id" onclick="fetch('/fixture/submit',{method:'POST'}).then(()=>this.textContent='已提交')">确认</a></div><script>const names=${j(task.passengers)};function render(){passengerForm.innerHTML=[...document.querySelectorAll('#normal_passenger_id input:checked')].map(b=>'<div><input id="passenger_name_'+b.value+'" value="'+names[b.value]+'"><select id="seatType_'+b.value+'"><option value="O">二等座</option><option value="M">一等座</option></select><select id="ticketType_'+b.value+'"><option value="1">成人票</option></select></div>').join('')}</script>`)); return;
    }
    if (path === '/otn/view/lineUp_toPay.html') {
      res.end(html(`<div id="ticket_card_list"><div class="ticket-card"><div class="ticket-date">${task.date}</div><div class="ticket-number">G101</div><div class="ticket-station-start"><div class="ticket-station-name" title="${task.from}">${task.from}</div><div class="ticket-station-time">18:00</div></div><div class="ticket-station-end"><div class="ticket-station-name" title="${task.to}">${task.to}</div></div><div class="ticket-info-txt"><span>二等座</span></div></div></div><div id="planList"></div><input type="checkbox" id="contact_train"><div id="is_open">已关闭<span class="switch"></span></div><div id="dafaultTime" timeitem="20" onclick="date_box.style.display='block'">开车前20分钟</div><ul id="date_box" style="display:none"><li timeitem="20" onclick="dafaultTime.setAttribute('timeitem','20');date_box.style.display='none'">开车前20分钟</li></ul><ul id="passenge_list">${task.passengers.map((n,i) => `<li><label title="${n}"><input class="chose-pass-dom" type="checkbox" value="${i}" onchange="render()">${n}</label></li>`).join('')}</ul><div id="on_chick_passenger"></div><div id="order_detail"><ul class="order-detail-list">${state.hidePrice ? '' : `<li>支付总金额 ¥${state.price}</li>`}</ul></div><a id="toPayBtn" onclick="fetch('/fixture/submit',{method:'POST'}).then(()=>this.textContent='已提交')">提交订单</a><script>const names=${j(task.passengers)};function render(){document.getElementById('on_chick_passenger').innerHTML='<table>'+[...document.querySelectorAll('#passenge_list input:checked')].map(b=>'<tr><td>1</td><td><div class="sel-inner">成人票</div></td><td><input class="name-input" value="'+names[b.value]+'"></td></tr>').join('')+'</table>'}</script>`)); return;
    }
    res.statusCode = 404; res.end('not found');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture failed');
  return { state, origin: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}
