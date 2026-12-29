// Vanilla JS product builder shared by the preview page and the live website.
// It is embedded in the server-rendered HTML so it works without a separate
// framework bundle. Keep it free of template literals: the data is injected
// through the __BUILDER_DATA__ placeholder.
export const BUILDER_CLIENT_JS = String.raw`(function(){
var DATA = __BUILDER_DATA__;
var mode = DATA.mode;
var ref = DATA.ref;
var menu = DATA.menu || [];
var settings = DATA.settings || {};
var cart = [];
var active = null;
function money(m){return 'KSh '+Number((m||0)/100).toLocaleString('en-KE',{maximumFractionDigits:2});}
function el(tag,attrs,text){var e=document.createElement(tag);if(attrs)Object.keys(attrs).forEach(function(k){if(k==='class')e.className=attrs[k];else e.setAttribute(k,attrs[k]);});if(text!=null)e.textContent=text;return e;}
function byId(list,id){for(var i=0;i<list.length;i++){if(list[i].id===id)return list[i];}return null;}
function findProduct(id){return byId(menu,id);}
function optOf(product,id){if(!product||!product.groups)return null;for(var i=0;i<product.groups.length;i++){var g=product.groups[i];var o=byId(g.options,id);if(o)return {group:g,option:o};}return null;}
function root(){return document.getElementById('builderRoot');}
if(!root()){return;}

var toast=null;
function showToast(msg){if(!toast){toast=el('div',{'class':'builder-toast',role:'status','aria-live':'polite'});document.body.appendChild(toast);}toast.textContent=msg;toast.classList.add('show');window.setTimeout(function(){if(toast)toast.classList.remove('show');},1800);}
function cartCount(){var n=0;for(var i=0;i<cart.length;i++)n+=cart[i].quantity;return n;}
function updateBadge(){var badges=document.querySelectorAll('[data-cart-count]');for(var i=0;i<badges.length;i++)badges[i].textContent=String(cartCount());}

function priceLine(line){
  var product=findProduct(line.productId);if(!product)return line.unitMinor||0;
  var unit=product.priceMinor;
  (line.selectedOptions||[]).forEach(function(id){var f=optOf(product,id);if(f)unit+=f.option.priceMinor;});
  return unit;
}
function lineSummary(product,line){
  var parts=[];
  (line.selectedOptions||[]).forEach(function(id){var f=optOf(product,id);if(f)parts.push(f.option.name);});
  if(line.fields){Object.keys(line.fields).forEach(function(k){if(line.fields[k])parts.push(line.fields[k]);});}
  return parts.join(', ');
}

// ---------- product grid ----------
var app=document.getElementById('orderApp');
function renderGrid(){
  if(!app)return;
  app.innerHTML='';
  if(!menu.length){app.appendChild(el('p',null,'Menu coming soon.'));return;}
  var sec=el('div',{'class':'builder-head'});
  var heading=el('div');
  heading.appendChild(el('h3',{'class':'builder-title'},mode==='preview'?'Try building your order':'Build your order'));
  heading.appendChild(el('p',{'class':'builder-sub'},mode==='preview'?'Tap a dish to open the interactive product builder. This is a demonstration menu.':'Choose a dish, customise it and watch the price update.'));
  sec.appendChild(heading);
  var cartBtn=el('button',{'class':'btn-sun builder-cart-btn',type:'button'},'Cart (');
  var cnt=el('span',null,'0');cnt.setAttribute('data-cart-count','');cartBtn.appendChild(cnt);cartBtn.appendChild(document.createTextNode(')'));
  cartBtn.style.marginTop='0';
  cartBtn.addEventListener('click',function(){openCart();});
  sec.appendChild(cartBtn);
  app.appendChild(sec);
  var grid=el('div',{'class':'menu-grid builder-grid'});
  menu.forEach(function(product){
    var card=el('div',{'class':'dish builder-card'});
    var photo=el('div',{'class':'dish-photo'});
    if(product.imageUrl){var img=el('img',{src:product.imageUrl,alt:product.name,loading:'lazy',decoding:'async'});photo.appendChild(img);}
    card.appendChild(photo);
    var body=el('div',{'class':'dish-body'});
    body.appendChild(el('h3',null,product.name));
    if(product.description)body.appendChild(el('p',null,product.description));
    body.appendChild(el('span',{'class':'price'},money(product.priceMinor)));
    var btn=el('button',{'class':'btn-sun builder-open',type:'button'},product.groups&&product.groups.length?'Build this':'Add to cart');
    btn.style.marginTop='12px';btn.style.minHeight='44px';btn.style.fontSize='14px';btn.style.padding='0 18px';
    btn.addEventListener('click',function(){
      if(product.groups&&product.groups.length){openBuilder(product);}
      else{addSimple(product);}
    });
    body.appendChild(btn);card.appendChild(body);grid.appendChild(card);
  });
  app.appendChild(grid);
}

function addSimple(product){
  var line={productId:product.id,name:product.name,imageUrl:product.imageUrl,quantity:1,selectedOptions:[],fields:{},unitMinor:product.priceMinor};
  cart.push(line);updateBadge();showToast('Added '+product.name+' to your cart');renderCartPanel();
}

// ---------- builder modal ----------
var modal=null;
function closeModal(){if(modal&&modal.parentNode)modal.parentNode.removeChild(modal);modal=null;active=null;}
function openBuilder(product){
  closeModal();
  active={product:product,selected:{},fields:{},quantity:1,tab:0};
  // default selections
  (product.groups||[]).forEach(function(g){active.selected[g.id]=[];if(g.groupType==='select'){(g.options||[]).forEach(function(o){if(o.isDefault&&o.available)active.selected[g.id].push(o.id);});}});
  modal=el('div',{'class':'builder-overlay',role:'dialog','aria-modal':'true','aria-label':'Customise '+product.name});
  var sheet=el('div',{'class':'builder-sheet'});
  var close=el('button',{'class':'builder-close',type:'button','aria-label':'Close builder'},'×');
  close.addEventListener('click',closeModal);
  sheet.appendChild(close);
  var stage=el('div',{'class':'plate-stage'});
  var plate=el('div',{'class':'plate'});
  var mainImg=el('img',{'class':'plate-main',src:product.imageUrl||'',alt:product.name});
  mainImg.addEventListener('error',function(){mainImg.style.display='none';});
  plate.appendChild(mainImg);
  var itemsLayer=el('div',{'class':'plate-items'});
  plate.appendChild(itemsLayer);
  stage.appendChild(plate);
  var tray=el('div',{'class':'plate-tray'});
  stage.appendChild(tray);
  sheet.appendChild(stage);
  var info=el('div',{'class':'builder-info'});
  info.appendChild(el('h3',null,product.name));
  if(product.description)info.appendChild(el('p',{'class':'builder-desc'},product.description));
  var baseRow=el('div',{'class':'builder-price-row'});
  baseRow.appendChild(el('span',null,'Base price'));
  baseRow.appendChild(el('strong',null,money(product.priceMinor)));
  info.appendChild(baseRow);
  sheet.appendChild(info);
  var tabs=el('div',{'class':'group-tabs',role:'tablist','aria-label':'Customisation groups'});
  var panel=el('div',{'class':'group-panel'});
  sheet.appendChild(tabs);sheet.appendChild(panel);
  var breakdown=el('div',{'class':'price-breakdown','aria-live':'polite'});
  sheet.appendChild(breakdown);
  var footer=el('div',{'class':'builder-footer'});
  var msg=el('div',{'class':'builder-msg'});
  footer.appendChild(msg);
  sheet.appendChild(footer);

  function selectedItems(){
    var out=[];
    (product.groups||[]).forEach(function(g){
      if(g.groupType!=='select')return;
      var ids=active.selected[g.id]||[];
      ids.forEach(function(id){var o=byId(g.options,id);if(o)out.push({group:g,option:o});});
    });
    return out;
  }
  function unitPrice(){
    var total=product.priceMinor;
    selectedItems().forEach(function(x){total+=x.option.priceMinor;});
    return total;
  }
  function renderPlate(){
    itemsLayer.innerHTML='';tray.innerHTML='';
    var list=selectedItems();
    list.slice(0,6).forEach(function(x,i){
      var wrap=el('div',{'class':'plate-item slot-'+i,title:x.option.name});
      if(x.option.imageUrl){var im=el('img',{src:x.option.imageUrl,alt:x.option.name});im.addEventListener('error',function(){im.style.display='none';});wrap.appendChild(im);}
      wrap.appendChild(el('span',null,x.option.name));
      itemsLayer.appendChild(wrap);
    });
    list.slice(6).forEach(function(x){
      var chip=el('div',{'class':'tray-item'});
      if(x.option.imageUrl){var im2=el('img',{src:x.option.imageUrl,alt:x.option.name});im2.addEventListener('error',function(){im2.style.display='none';});chip.appendChild(im2);}
      chip.appendChild(el('span',null,x.option.name));
      tray.appendChild(chip);
    });
    var s=el('p',{'class':'plate-caption'},list.length===0?'Your plate: '+product.name:('Your plate: '+product.name+' + '+list.length+' selected item'+(list.length===1?'':'s')));
    tray.appendChild(s);
  }
  function renderTabs(){
    tabs.innerHTML='';
    (product.groups||[]).forEach(function(g,idx){
      var t=el('button',{'class':'group-tab'+(idx===active.tab?' active':''),type:'button',role:'tab'},g.name+(g.required?' *':''));
      t.setAttribute('aria-selected',idx===active.tab?'true':'false');
      t.addEventListener('click',function(){active.tab=idx;renderTabs();renderPanel();});
      tabs.appendChild(t);
    });
  }
  function toggleOption(g,o){
    if(!o.available)return;
    var list=active.selected[g.id]||[];
    var at=list.indexOf(o.id);
    if(at>=0){list.splice(at,1);}
    else{
      if(!g.multiple){list=[o.id];}
      else{
        var max=Math.max(1,g.maxSelect||g.options.length);
        if(list.length>=max){msg.textContent='You can choose up to '+max+' in '+g.name+'.';return;}
        list.push(o.id);
      }
    }
    active.selected[g.id]=list;msg.textContent='';
    renderPlate();renderPanel();renderBreakdown();renderFooter();
  }
  function renderPanel(){
    panel.innerHTML='';
    var g=(product.groups||[])[active.tab];
    if(!g)return;
    var hint=el('p',{'class':'group-hint'},g.groupType==='select'
      ? (g.required?'Required · ':'Optional · ')+(g.multiple?('choose up to '+Math.max(1,g.maxSelect)):'choose one')
      : (g.groupType==='date'?'Choose a date':'Enter a short message'));
    panel.appendChild(hint);
    if(g.groupType==='select'){
      var grid=el('div',{'class':'option-grid'});
      (g.options||[]).forEach(function(o){
        var chosen=(active.selected[g.id]||[]).indexOf(o.id)>=0;
        var b=el('button',{'class':'option-card'+(chosen?' selected':'')+(o.available?'':' disabled'),type:'button','aria-pressed':chosen?'true':'false'});
        if(!o.available)b.setAttribute('disabled','disabled');
        if(o.imageUrl){var im=el('img',{src:o.imageUrl,alt:'',loading:'lazy'});im.addEventListener('error',function(){im.style.display='none';});b.appendChild(im);}
        var txt=el('span',{'class':'option-text'});
        txt.appendChild(el('strong',null,o.name));
        txt.appendChild(el('small',null,o.priceMinor>0?'+'+money(o.priceMinor):'Included'));
        b.appendChild(txt);
        b.addEventListener('click',function(){toggleOption(g,o);});
        grid.appendChild(b);
      });
      panel.appendChild(grid);
    }else{
      var input=el('input',{type:g.groupType==='date'?'date':'text',placeholder:g.groupType==='date'?'Select date':'e.g. Happy Birthday',value:active.fields[g.id]||''});
      input.setAttribute('aria-label',g.name);
      input.addEventListener('input',function(){active.fields[g.id]=input.value;renderBreakdown();renderFooter();});
      panel.appendChild(input);
    }
  }
  function renderBreakdown(){
    breakdown.innerHTML='';
    var rows=[];
    rows.push(['Base price',product.priceMinor,false]);
    selectedItems().forEach(function(x){rows.push([x.group.name+': '+x.option.name,x.option.priceMinor,false]);});
    (product.groups||[]).forEach(function(g){
      if(g.groupType==='select')return;
      var v=(active.fields[g.id]||'').trim();if(v)rows.push([g.name+': '+v,0,false]);
    });
    rows.forEach(function(r){
      if(r[2])return;
      var row=el('div',{'class':'price-line'});
      row.appendChild(el('span',null,r[0]));
      row.appendChild(el('span',null,r[1]>0?'+'+money(r[1]):money(r[1])));
      breakdown.appendChild(row);
    });
    var totalRow=el('div',{'class':'price-line total'});
    totalRow.appendChild(el('strong',null,'Total per item'));
    totalRow.appendChild(el('strong',null,money(unitPrice())));
    breakdown.appendChild(totalRow);
  }
  function validate(){
    var groups=product.groups||[];
    for(var i=0;i<groups.length;i++){
      var g=groups[i];
      if(g.groupType==='select'){
        var n=(active.selected[g.id]||[]).length;
        if(g.required&&n===0)return g.name+' is required.';
        if(n<g.minSelect)return 'Choose at least '+g.minSelect+' in '+g.name+'.';
        if(n>Math.max(1,g.maxSelect))return 'Choose at most '+g.maxSelect+' in '+g.name+'.';
      }else{
        var v=(active.fields[g.id]||'').trim();
        if(g.required&&!v)return g.name+' is required.';
      }
    }
    return '';
  }
  function renderFooter(){
    footer.innerHTML='';
    footer.appendChild(msg);
    var row=el('div',{'class':'builder-footer-row'});
    var qty=el('div',{'class':'qty-stepper'});
    var minus=el('button',{type:'button','aria-label':'Decrease quantity'},'−');
    var num=el('span',null,String(active.quantity));
    var plus=el('button',{type:'button','aria-label':'Increase quantity'},'+');
    minus.addEventListener('click',function(){if(active.quantity>1)active.quantity--;renderFooter();});
    plus.addEventListener('click',function(){if(active.quantity<50)active.quantity++;renderFooter();});
    qty.appendChild(minus);qty.appendChild(num);qty.appendChild(plus);
    row.appendChild(qty);
    var add=el('button',{'class':'btn-sun',type:'button'},'Add to cart · '+money(unitPrice()*active.quantity));
    add.style.marginTop='0';add.style.flex='1';
    add.addEventListener('click',function(){
      var problem=validate();if(problem){msg.textContent=problem;return;}
      var fields={};(product.groups||[]).forEach(function(g){if(g.groupType!=='select'){var v=(active.fields[g.id]||'').trim();if(v)fields[g.id]=v;}});
      var selectedIds=[];selectedItems().forEach(function(x){selectedIds.push(x.option.id);});
      var line={productId:product.id,name:product.name,imageUrl:product.imageUrl,quantity:active.quantity,selectedOptions:selectedIds,fields:fields,unitMinor:unitPrice()};
      cart.push(line);updateBadge();renderCartPanel();
      showToast('Added '+product.name+' to your cart');
      closeModal();
    });
    row.appendChild(add);
    footer.appendChild(row);
  }
  renderPlate();renderTabs();renderPanel();renderBreakdown();renderFooter();

  // keyboard escape
  modal.addEventListener('click',function(ev){if(ev.target===modal)closeModal();});
  modal.appendChild(sheet);
  document.body.appendChild(modal);
}

// ---------- cart drawer ----------
var cartDrawer=null;
function closeCart(){if(cartDrawer&&cartDrawer.parentNode)cartDrawer.parentNode.removeChild(cartDrawer);cartDrawer=null;}
function openCart(){
  closeCart();
  cartDrawer=el('div',{'class':'builder-overlay',role:'dialog','aria-modal':'true','aria-label':'Your cart'});
  var sheet=el('div',{'class':'builder-sheet cart-sheet'});
  var close=el('button',{'class':'builder-close',type:'button','aria-label':'Close cart'},'×');
  close.addEventListener('click',closeCart);sheet.appendChild(close);
  var body=el('div',{'class':'cart-body'});
  sheet.appendChild(body);cartDrawer.appendChild(sheet);
  cartDrawer.addEventListener('click',function(ev){if(ev.target===cartDrawer)closeCart();});
  document.body.appendChild(cartDrawer);
  renderCartPanel();
}
function renderCartPanel(){
  if(!cartDrawer)return;
  var body=cartDrawer.querySelector('.cart-body');if(!body)return;body.innerHTML='';
  body.appendChild(el('h3',null,'Your cart ('+cartCount()+')'));
  if(!cart.length){body.appendChild(el('p',{'class':'builder-sub'},'Your cart is empty. Add something from the menu.'));return;}
  var subtotal=0;
  cart.forEach(function(line,index){
    var product=findProduct(line.productId);
    var unit=priceLine(line);var lineTotal=unit*line.quantity;subtotal+=lineTotal;
    var row=el('div',{'class':'cart-line'});
    if(line.imageUrl){var im=el('img',{'class':'cart-thumb',src:line.imageUrl,alt:''});im.addEventListener('error',function(){im.style.display='none';});row.appendChild(im);}
    var info=el('div',{'class':'cart-info'});
    info.appendChild(el('strong',null,line.name));
    var summary=product?lineSummary(product,line):'';if(summary)info.appendChild(el('span',{'class':'cart-opts'},summary));
    var controls=el('div',{'class':'cart-controls'});
    var minus=el('button',{type:'button','aria-label':'Decrease quantity'},'−');
    minus.addEventListener('click',function(){if(line.quantity>1){line.quantity--;}else{cart.splice(index,1);}updateBadge();renderCartPanel();});
    var num=el('span',null,String(line.quantity));
    var plus=el('button',{type:'button','aria-label':'Increase quantity'},'+');
    plus.addEventListener('click',function(){if(line.quantity<50)line.quantity++;updateBadge();renderCartPanel();});
    var dup=el('button',{'class':'link-btn',type:'button'},'Duplicate');
    dup.addEventListener('click',function(){var copy=JSON.parse(JSON.stringify(line));cart.push(copy);updateBadge();renderCartPanel();});
    var rm=el('button',{'class':'link-btn',type:'button'},'Remove');
    rm.addEventListener('click',function(){cart.splice(index,1);updateBadge();renderCartPanel();});
    controls.appendChild(minus);controls.appendChild(num);controls.appendChild(plus);
    info.appendChild(controls);
    var actions=el('div',{'class':'cart-actions'});actions.appendChild(dup);actions.appendChild(rm);
    info.appendChild(actions);
    row.appendChild(info);
    row.appendChild(el('span',{'class':'cart-price'},money(lineTotal)));
    body.appendChild(row);
  });
  var sumRow=el('div',{'class':'cart-subtotal'});sumRow.appendChild(el('strong',null,'Subtotal'));sumRow.appendChild(el('strong',null,money(subtotal)));
  body.appendChild(sumRow);
  var checkout=el('button',{'class':'btn-sun',type:'button'},mode==='preview'?'Proceed to demonstration checkout':'Checkout · '+money(subtotal));
  checkout.style.width='100%';checkout.style.marginTop='12px';
  checkout.addEventListener('click',function(){if(mode==='preview'){showDemoCheckout(subtotal);}else{showLiveCheckout(subtotal);}});
  body.appendChild(checkout);
  if(mode==='preview'){
    body.appendChild(el('p',{'class':'builder-sub'},'Preview cart only. This demonstration never creates a real order or payment.'));
  }
}

// ---------- preview demonstration checkout ----------
function showDemoCheckout(subtotal){
  var body=cartDrawer?cartDrawer.querySelector('.cart-body'):null;if(!body)return;
  body.innerHTML='';
  body.appendChild(el('h3',null,'Demonstration checkout'));
  body.appendChild(el('p',{'class':'builder-sub'},'This is a preview. No real order is created and no payment is taken.'));
  var name=el('input',{type:'text',placeholder:'Your name (optional)'});
  var phone=el('input',{type:'tel',placeholder:'Phone (optional)'});
  var pay=el('button',{'class':'btn-sun',type:'button'},'Complete demonstration order');
  pay.style.width='100%';pay.style.marginTop='12px';
  var status=el('div',{'class':'builder-msg'});
  pay.addEventListener('click',function(){
    pay.disabled=true;status.textContent='Validating your order...';
    var payload={customerName:name.value,customerPhone:phone.value,items:cart.map(function(l){return {menuItemId:l.productId,quantity:l.quantity,selectedOptions:l.selectedOptions,fields:l.fields};})};
    fetch('/api/public/'+'demo/'+ref+'/demo-order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
      .then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});})
      .then(function(res){
        if(!res.ok){status.textContent=(res.d&&res.d.error&&res.d.error.message)||'Could not validate the demonstration order.';pay.disabled=false;return;}
        var data=res.d.data;
        body.innerHTML='';
        body.appendChild(el('h3',null,'Demonstration order ready'));
        body.appendChild(el('p',{'class':'builder-sub'},'Reference '+data.reference+' · Total '+money(data.totalMinor)));
        body.appendChild(el('p',{'class':'demo-note'},data.message));
        body.appendChild(el('p',{'class':'builder-sub'},'In a live restaurant website this same cart sends the exact selections and server-validated price to that restaurant\'s own MegaPay checkout.'));
        var again=el('button',{'class':'btn-sun',type:'button'},'Keep shopping');
        again.style.width='100%';again.style.marginTop='12px';again.addEventListener('click',closeCart);body.appendChild(again);
        cart=[];updateBadge();renderGrid();
      })
      .catch(function(){status.textContent='Network error. Please try again.';pay.disabled=false;});
  });
  body.appendChild(el('label',{'class':'builder-field'},'Name'));body.appendChild(name);
  body.appendChild(el('label',{'class':'builder-field'},'Phone'));body.appendChild(phone);
  body.appendChild(pay);body.appendChild(status);
  var back=el('button',{'class':'link-btn',type:'button'},'Back to cart');back.addEventListener('click',renderCartPanel);body.appendChild(back);
}

// ---------- live checkout (uses existing order + MegaPay flow) ----------
function showLiveCheckout(){
  var body=cartDrawer?cartDrawer.querySelector('.cart-body'):null;if(!body)return;
  body.innerHTML='';
  body.appendChild(el('h3',null,'Checkout'));
  function field(label,node){var l=el('label',{'class':'builder-field'},label);l.appendChild(node);return l;}
  var name=el('input',{type:'text',autocomplete:'name'});
  var phone=el('input',{type:'tel',placeholder:'2547...'});
  var fulfilment=el('select');
  if(settings.deliveryEnabled!==false)fulfilment.appendChild(el('option',{value:'delivery'},'Delivery'));
  if(settings.collectionEnabled!==false)fulfilment.appendChild(el('option',{value:'collection'},'Collection'));
  var area=null;
  if(settings.deliveryAreas&&settings.deliveryAreas.length){area=el('select');area.appendChild(el('option',{value:''},'Choose area'));settings.deliveryAreas.forEach(function(a){area.appendChild(el('option',{value:a.name},a.name+' ('+money(a.feeMinor)+')'));});}
  var address=el('input',{type:'text',placeholder:'Delivery address'});
  var notes=el('input',{type:'text',placeholder:'Notes (optional)'});
  body.appendChild(field('Your name',name));body.appendChild(field('Phone (M-Pesa)',phone));body.appendChild(field('Delivery or collection',fulfilment));
  var areaLabel=area?field('Delivery area',area):null;if(areaLabel)body.appendChild(areaLabel);
  var addressLabel=field('Delivery address',address);body.appendChild(addressLabel);
  body.appendChild(field('Notes',notes));
  function sync(){var d=fulfilment.value==='delivery';addressLabel.style.display=d?'block':'none';if(areaLabel)areaLabel.style.display=d?'block':'none';}
  fulfilment.addEventListener('change',sync);sync();
  var pay=el('button',{'class':'btn-sun',type:'button'},'Place order and pay');
  pay.style.width='100%';pay.style.marginTop='12px';
  var status=el('div',{'class':'builder-msg'});
  pay.addEventListener('click',function(){
    if(!cart.length){status.textContent='Your cart is empty.';return;}
    pay.disabled=true;status.textContent='Placing order...';
    var payload={customerName:name.value,customerPhone:phone.value,fulfilment:fulfilment.value,deliveryAddress:fulfilment.value==='delivery'?address.value:null,deliveryArea:fulfilment.value==='delivery'&&area?area.value:null,notes:notes.value,items:cart.map(function(l){return {menuItemId:l.productId,quantity:l.quantity,selectedOptions:l.selectedOptions,fields:l.fields};})};
    fetch('/api/public/sites/'+ref+'/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
      .then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});})
      .then(function(res){
        if(!res.ok){status.textContent=(res.d&&res.d.error&&res.d.error.message)||'Order failed.';pay.disabled=false;return;}
        var order=res.d.data.order;
        status.textContent='Order '+order.orderNumber+' placed. Total '+money(order.totalMinor)+'. Starting M-Pesa payment...';
        return fetch('/api/public/sites/'+ref+'/orders/'+order.id+'/pay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:order.trackingToken})})
          .then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});})
          .then(function(payRes){
            if(payRes.ok&&payRes.d.data.success){status.textContent=status.textContent+' '+payRes.d.data.message+' Check your phone and enter your M-Pesa PIN.';cart=[];updateBadge();renderGrid();}
            else{status.textContent=status.textContent+' '+((payRes.d&&payRes.d.error&&payRes.d.error.message)||(payRes.d&&payRes.d.data&&payRes.d.data.message)||'Payment could not start.');}
            pay.disabled=false;
          });
      })
      .catch(function(){status.textContent='Network error. Please try again.';pay.disabled=false;});
  });
  body.appendChild(pay);body.appendChild(status);
  var back=el('button',{'class':'link-btn',type:'button'},'Back to cart');back.addEventListener('click',renderCartPanel);body.appendChild(back);
}

renderGrid();updateBadge();renderCartPanel();
})();`

export function builderClientJs(data: unknown): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  return BUILDER_CLIENT_JS.replace('__BUILDER_DATA__', json)
}
