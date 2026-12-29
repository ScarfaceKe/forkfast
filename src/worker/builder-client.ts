// Vanilla JS animated product builder shared by the preview page and the live
// website. One visual engine renders product-specific layer plans (burger
// stack, pizza, wrap, plate, platter, cake tiers, glass layers, desserts,
// hotdogs, fries and sandwiches). It is embedded in the server-rendered HTML
// so it works without a separate framework bundle. Keep it free of template
// literals: the data is injected through the __BUILDER_DATA__ placeholder.
export const BUILDER_CLIENT_JS = String.raw`(function(){
var DATA = __BUILDER_DATA__;
var mode = DATA.mode;
var ref = DATA.ref;
var menu = DATA.menu || [];
var settings = DATA.settings || {};
var cart = [];
var active = null;
var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
var skipAnim = reduceMotion;
function money(m){return 'KSh '+Number((m||0)/100).toLocaleString('en-KE',{maximumFractionDigits:2});}
function el(tag,attrs,text){var e=document.createElement(tag);if(attrs)Object.keys(attrs).forEach(function(k){if(k==='class')e.className=attrs[k];else if(k==='style')e.setAttribute('style',attrs[k]);else e.setAttribute(k,attrs[k]);});if(text!=null)e.textContent=text;return e;}
function byId(list,id){for(var i=0;i<list.length;i++){if(list[i].id===id)return list[i];}return null;}
function findProduct(id){return byId(menu,id);}
function optOf(product,id){if(!product||!product.groups)return null;for(var i=0;i<product.groups.length;i++){var g=product.groups[i];var o=byId(g.options,id);if(o)return {group:g,option:o};}return null;}
function root(){return document.getElementById('orderApp')||document.getElementById('builderRoot');}
if(!root()){return;}

var toast=null;
function showToast(msg){if(!toast){toast=el('div',{'class':'builder-toast',role:'status','aria-live':'polite'});document.body.appendChild(toast);}toast.textContent=msg;toast.classList.add('show');window.setTimeout(function(){if(toast)toast.classList.remove('show');},1800);}
function cartCount(){var n=0;for(var i=0;i<cart.length;i++)n+=cart[i].quantity;return n;}
function updateBadge(){var badges=document.querySelectorAll('[data-cart-count]');for(var i=0;i<badges.length;i++)badges[i].textContent=String(cartCount());}

function optionCharge(group,option){
  var base=Number(option.priceMinor||0);
  if(group&&group.pricingMode==='weight'){
    var grams=Number(option.weightGrams||0);
    if(!grams)return 0;
    return Math.round(base*grams/1000);
  }
  return Math.round(base);
}
function halfPrice(value){return Math.round(Number(value||0)/2);}
function customImage(url){return !!(url&&String(url).indexOf('/customers/')>=0);}
function discountOf(product,subtotal){
  var pct=Math.max(0,Math.min(90,Number(product&&product.discountPercent||0)));
  return pct>0?Math.round(subtotal*pct/100):0;
}
function halfItems(product,line){
  var out=[];
  if(!product||!line.halves)return out;
  (product.groups||[]).forEach(function(g){
    if(!g.halfAndHalf||g.groupType!=='select')return;
    var h=line.halves[g.id];if(!h)return;
    ['left','right'].forEach(function(side){
      (h[side]||[]).forEach(function(id){var o=byId(g.options,id);if(o)out.push({group:g,option:o,half:side});});
    });
  });
  return out;
}
function priceLine(line){
  var product=findProduct(line.productId);if(!product)return line.unitMinor||0;
  if(typeof line.unitMinor==='number'&&line.priceLocked)return line.unitMinor;
  var unit=product.priceMinor;
  (line.selectedOptions||[]).forEach(function(id){var f=optOf(product,id);if(f)unit+=optionCharge(f.group,f.option);});
  halfItems(product,line).forEach(function(x){unit+=halfPrice(optionCharge(x.group,x.option));});
  return Math.max(0,unit-discountOf(product,unit));
}
function lineSummary(product,line){
  var parts=[];
  (line.selectedOptions||[]).forEach(function(id){var f=optOf(product,id);if(f)parts.push(f.option.name);});
  halfItems(product,line).forEach(function(x){parts.push(x.option.name+' ('+x.half+' half)');});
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
  heading.appendChild(el('p',{'class':'builder-sub'},mode==='preview'?'Tap a dish to open the interactive animated builder. This is a demonstration menu.':'Choose a dish, customise it and watch your food assemble on screen.'));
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
    if(product.imageUrl){var img=el('img',{src:product.imageUrl,alt:product.name,loading:'lazy',decoding:'async'});img.addEventListener('error',function(){img.style.display='none';});photo.appendChild(img);}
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
  var line={productId:product.id,name:product.name,imageUrl:product.imageUrl,quantity:1,selectedOptions:[],fields:{},halves:{},unitMinor:product.priceMinor};
  cart.push(line);updateBadge();showToast('Added '+product.name+' to your cart');renderCartPanel();
}

// ---------- visual assembly engine ----------
function roleOf(name){
  var n=String(name||'').toLowerCase();
  if(/sauce|mayo|ketchup|mustard|chilli|chili|garlic|tamarind|caramel|ganache|syrup|bbq/.test(n))return 'sauce';
  if(/cheese/.test(n))return 'cheese';
  if(/extra patty|second patty/.test(n))return 'extra-patty';
  if(/egg/.test(n))return 'egg';
  if(/sausage/.test(n))return 'sausage';
  if(/patty|beef|chicken|mixed meat|meat|pepperoni|bacon|tuna/.test(n))return 'meat';
  if(/lettuce/.test(n))return 'lettuce';
  if(/tomato/.test(n))return 'tomato';
  if(/onion/.test(n))return 'onion';
  if(/pickle/.test(n))return 'pickle';
  if(/mushroom/.test(n))return 'mushroom';
  if(/bacon/.test(n))return 'bacon';
  if(/cabbage|coleslaw/.test(n))return 'vegetable';
  if(/salad|kachumbari|vegetable|veg/.test(n))return 'salad';
  if(/chips|fries/.test(n))return 'chips';
  if(/ugali/.test(n))return 'ugali';
  if(/rice|pilau/.test(n))return 'rice';
  if(/soda|juice|water|drink|shake/.test(n))return 'drink';
  if(/ice/.test(n))return 'ice';
  if(/milk|dairy|oat|almond/.test(n))return 'milk';
  if(/cream/.test(n))return 'cream';
  if(/fruit|mango|lemon|strawberry|passion|orange|watermelon/.test(n))return 'fruit';
  if(/bread|bun/.test(n))return 'bread';
  if(/fish|samaki|tilapia|perch|catfish|sardine/.test(n))return 'fish';
  if(/flavour|flavor|vanilla|chocolate|red velvet|marble|hazelnut/.test(n))return 'flavour';
  return 'ingredient';
}
function buildLayers(product,selectedItems,halfItems,fields){
  var type=product.builderType||'plate';
  var layers=[];
  var fullName=String(product.name||'Your order');
  var seq=0;
  function add(kind,name,slot,order,extra){
    var layer={key:kind+':'+(extra&&extra.optionId?extra.optionId:(kind+'-'+seq)),kind:kind,name:name,slot:slot||'stack',order:order,imageUrl:extra&&extra.imageUrl||null,half:extra&&extra.half||null,optionId:extra&&extra.optionId,weightGrams:extra&&extra.weightGrams};
    layers.push(layer);seq+=1;return layer;
  }
  function forEachEntry(fn){
    selectedItems.forEach(function(x){fn(x.group,x.option,null);});
    halfItems.forEach(function(x){fn(x.group,x.option,x.half);});
  }
  if(type==='burger'){
    add('bun-bottom','Bottom bun','stack',10);
    var hasExtra=selectedItems.concat(halfItems).some(function(x){return /extra patty|second patty/i.test(x.option.name);});
    forEachEntry(function(g,o,half){
      var gn=String(g.name||'').toLowerCase();
      if(gn.indexOf('size')>=0)return;
      var n=String(o.name).toLowerCase();
      if(/chips|fries/.test(n)){add('extra',o.name,'side',110,{optionId:o.id,imageUrl:o.imageUrl});return;}
      if(/soda|juice|water/.test(n)){add('extra',o.name,'drink',120,{optionId:o.id,imageUrl:o.imageUrl});return;}
      var r=roleOf(o.name);var kind=r;var order=75;
      if(r==='meat'||r==='sausage'||r==='extra-patty'||r==='fish'){kind='patty';order=(r==='extra-patty'||/extra patty|second patty/.test(n))?80:20;}
      else if(r==='cheese')order=(hasExtra&&/extra cheese/.test(n))?90:30;
      else if(r==='lettuce')order=40;else if(r==='tomato')order=50;else if(r==='onion')order=60;
      else if(r==='pickle')order=65;else if(r==='mushroom')order=66;else if(r==='egg')order=67;else if(r==='bacon')order=68;
      else if(r==='sauce')order=70;else if(r==='bread')return;else order=75+seq*0.001;
      add(kind,o.name,order>=80&&order<100?'extra':'stack',order,{optionId:o.id,imageUrl:o.imageUrl});
    });
    add('bun-top','Top bun','top',200);
  }else if(type==='pizza'){
    add('pizza-base','Pizza base','base',10);
    add('pizza-sauce','Tomato sauce','base',20);
    add('pizza-cheese','Mozzarella cheese','base',30);
    forEachEntry(function(g,o,half){
      var gn=String(g.name||'').toLowerCase();
      if(/size|crust|side|drink/.test(gn))return;
      var r=roleOf(o.name);
      var kind=r==='cheese'?'pizza-extra-cheese':(r==='meat'||r==='sausage'||r==='bacon')?'pizza-meat':r==='sauce'?'pizza-sauce':r==='ingredient'?'pizza-topping':'pizza-veg';
      var order=kind==='pizza-meat'?40:kind==='pizza-veg'?50:kind==='pizza-topping'?60:kind==='pizza-extra-cheese'?80:45;
      add(kind,o.name,half?'half-'+half:'whole',order+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl,half:half});
    });
  }else if(type==='shawarma'){
    add('wrap-open','Open wrap bread','wrap',10);
    forEachEntry(function(g,o){
      var gn=String(g.name||'').toLowerCase();
      if(/wrap/.test(gn))return;
      if(/side|drink/.test(gn)){add('extra',o.name,'side',110,{optionId:o.id,imageUrl:o.imageUrl});return;}
      var r=roleOf(o.name);
      var kind=r==='cheese'?'cheese':(r==='meat'||r==='sausage'||r==='fish')?'meat':r==='sauce'?'sauce':(r==='salad'||r==='lettuce'||r==='tomato'||r==='onion'||r==='pickle'||r==='vegetable')?'vegetable':'filling';
      var order=kind==='meat'?20:kind==='cheese'?30:kind==='vegetable'?40:kind==='sauce'?50:60;
      add(kind,o.name,'wrap',order+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl});
    });
    add('wrap-fold','Wrap folded','wrap',200);
  }else if(type==='cake'){
    var snap=selectedItems.concat(halfItems);
    function countOf(re,def){for(var i=0;i<snap.length;i++){var s=snap[i];if(re.test(s.group.name)||re.test(s.option.name)){var m=String(s.option.name).match(/\d+/);if(m)return Number(m[0]);}}return def;}
    var tiers=Math.max(1,Math.min(4,countOf(/tier/i,1)));
    var perTier=Math.max(1,Math.min(5,countOf(/layer/i,1)));
    var filling=null,frosting=null;
    snap.forEach(function(s){if(/filling/i.test(s.group.name))filling=s;if(/frosting/i.test(s.group.name))frosting=s;});
    var order=10;
    for(var tier=0;tier<tiers;tier++){
      for(var l=0;l<perTier;l++){
        add('cake-layer','Cake layer '+(l+1),'tier-'+tier,order,{optionId:'layer-'+tier+'-'+l});
        layers[layers.length-1].tier=tier;
        order+=10;
        if(filling&&l<perTier-1){add('filling',filling.option.name,'tier-'+tier,order-5,{optionId:filling.option.id});}
      }
      if(tier<tiers-1)order+=5;
    }
    if(filling&&perTier===1)add('filling',filling.option.name,'tier-0',15,{optionId:filling.option.id});
    add('frosting',frosting?frosting.option.name:'Frosting','frosting',order+10,{optionId:frosting?frosting.option.id:null});
    snap.forEach(function(s){
      var g=(s.group.name+' '+s.option.name).toLowerCase();
      if(/decor|fruit|drip|flower|photo/.test(g))add('decoration',s.option.name,'top',300+seq,{optionId:s.option.id,imageUrl:s.option.imageUrl});
    });
    if(fields&&fields['cake-inscription'])add('inscription',fields['cake-inscription'],'front',400,{optionId:'inscription'});
    if(fields&&fields['cake-reference'])add('reference',fields['cake-reference'],'label',410,{optionId:'reference'});
  }else if(type==='drink'){
    add('glass','Empty glass','glass',0,{optionId:'glass'});
    add('liquid',fullName,'liquid',10,{optionId:'liquid'});
    forEachEntry(function(g,o){
      var gn=(g.name+' '+o.name).toLowerCase();
      var n=o.name.toLowerCase();
      var role=/fruit|mango|lemon|strawberry|passion|orange|watermelon/.test(gn)?'fruit':/flavour|flavor|vanilla|caramel|hazelnut/.test(gn)?'flavour':/milk|dairy|oat|almond|cream/.test(gn)?'milk':/ice/.test(gn)?'ice':/garnish|mint|umbrella|whipped/.test(gn)?'garnish':/addon|shot|syrup|cream/.test(gn)?'topping':/sugar/.test(gn)?'sugar':/size/.test(gn)?'style':'topping';
      if(role==='milk'&&/none|no milk/.test(n))return;
      if(role==='ice'){var cubes=/none/.test(n)?0:/less/.test(n)?2:/extra/.test(n)?6:4;if(!cubes)return;var ice=add('ice',o.name,'ice',50+seq*0.01,{optionId:o.id});ice.cubes=cubes;return;}
      if(role==='style'||role==='sugar')return;
      var order=role==='fruit'?20:role==='flavour'?30:role==='milk'?40:role==='topping'?60:70;
      add(role,o.name,role,order+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl});
    });
  }else if(type==='dessert'){
    var ln=fullName.toLowerCase();
    var subtype=/cone/.test(ln)?'cone':/brownie/.test(ln)?'brownie':/cheesecake/.test(ln)?'cheesecake':/pastry|croissant|doughnut|cupcake|bread|bakery/.test(ln)?'pastry':'cup';
    add(subtype,subtype==='cone'?'Cone':subtype==='brownie'?'Brownie':subtype==='cheesecake'?'Cheesecake slice':subtype==='pastry'?fullName:'Cup','base',0,{optionId:'base'});
    var snapD=selectedItems.concat(halfItems);
    var scoopEntry=null,flavourEntry=null;
    snapD.forEach(function(s){if(/scoop/i.test(s.group.name))scoopEntry=s;if(/flavour|flavor/i.test(s.group.name))flavourEntry=s;});
    var scoops=(subtype==='brownie'||subtype==='cheesecake'||subtype==='pastry')?0:Math.max(1,scoopEntry?Number((String(scoopEntry.option.name).match(/\d+/)||[1])[0]):1);
    for(var si=0;si<scoops;si++)add('scoop',flavourEntry?flavourEntry.option.name:'Scoop '+(si+1),'stack',10+si*10,{optionId:'scoop-'+si});
    snapD.forEach(function(s){
      var gn=String(s.group.name||'').toLowerCase();
      if(/scoop|flavour|flavor/.test(gn))return;
      var all=(s.group.name+' '+s.option.name).toLowerCase();
      var isSauce=/sauce|drizzle|caramel|chocolate sauce/.test(all);
      add(isSauce?'dessert-sauce':'dessert-topping',s.option.name,isSauce?'sauce':'top',(isSauce?50:60)+seq*0.01,{optionId:s.option.id,imageUrl:s.option.imageUrl});
    });
  }else if(type==='hotdog'){
    add('bun-bottom','Bun bottom','stack',10);
    forEachEntry(function(g,o){
      if(/size/i.test(g.name))return;
      var r=roleOf(o.name);
      var kind=(r==='sausage'||r==='meat')?'sausage':r==='cheese'?'cheese':r==='sauce'?'sauce':'topping';
      var order=kind==='sausage'?20:kind==='cheese'?30:kind==='topping'?40:50;
      add(kind,o.name,kind==='sauce'?'sauce':'stack',order+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl});
    });
    add('bun-top','Bun top','top',200);
  }else if(type==='fries'){
    add('fries','Fries','base',10,{optionId:'fries'});
    forEachEntry(function(g,o){
      if(/size/i.test(g.name))return;
      var r=roleOf(o.name);
      var kind=r==='cheese'?'fries-cheese':r==='sauce'?'sauce':'fries-topping';
      add(kind,o.name,'top',(kind==='fries-cheese'?20:kind==='fries-topping'?30:50)+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl});
    });
  }else if(type==='sandwich'){
    add('bread-bottom','Bread bottom','stack',10);
    forEachEntry(function(g,o){
      if(/bread/i.test(g.name))return;
      var r=roleOf(o.name);
      var kind=r==='cheese'?'cheese':(r==='meat'||r==='fish'||r==='egg')?'filling':r==='sauce'?'sauce':'vegetable';
      add(kind,o.name,'stack',(kind==='filling'?20:kind==='cheese'?30:kind==='vegetable'?40:50)+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl});
    });
    add('bread-top','Bread top','top',200);
  }else{
    var plateTypes={fish:1,bbq:1,chicken:1,meal:1,plate:1};
    var isPlate=!!plateTypes[type];
    add(type==='bbq'?'platter':(isPlate?'plate':'item'),type==='bbq'?'Platter':(isPlate?'Plate':'Item'),isPlate?'plate':'base',0,{optionId:'plate'});
    var mainName=fullName;
    if(type==='fish'){
      selectedItems.concat(halfItems).forEach(function(s){if(/fish type/i.test(s.group.name)||/tilapia|perch|catfish|sardine/i.test(s.option.name)){mainName=s.option.name;}});
      add('fish',mainName,'main',10,{optionId:'fish'});
    }else if(type==='chicken'){
      selectedItems.concat(halfItems).forEach(function(s){if(/portion/i.test(s.group.name))mainName=s.option.name;});
      add('chicken',mainName,'main',10,{optionId:'chicken'});
    }else if(type==='bbq'){
      var meatCount=0;
      selectedItems.concat(halfItems).forEach(function(s){
        if(/meat/i.test(s.group.name)&&!/weight/i.test(s.group.name)){meatCount++;add('meat',s.option.name,'grill',20+seq*0.01,{optionId:s.option.id,imageUrl:s.option.imageUrl});}
      });
      if(!meatCount)add('meat',mainName,'grill',20,{optionId:'meat'});
    }else if(type==='meal'){
      var mainEntry=null;
      selectedItems.concat(halfItems).forEach(function(s){if(/meal-main|main/i.test(s.group.name))mainEntry=s;});
      add('main',mainEntry?mainEntry.option.name:mainName,'main',10,{optionId:mainEntry?mainEntry.option.id:'main',imageUrl:mainEntry?mainEntry.option.imageUrl:null});
    }else{
      add('main',mainName,'main',10,{optionId:'main'});
    }
    var sideSlots=['left','right','top','bottom'];
    var sideIdx=0;
    forEachEntry(function(g,o){
      var gn=String(g.name||'').toLowerCase();
      if(type==='fish'&&/fish type/i.test(gn))return;
      if(type==='chicken'&&/portion/i.test(gn))return;
      if(type==='bbq'&&/meat/i.test(gn)&&!/weight/i.test(gn))return;
      if(type==='meal'&&/meal-main|main/i.test(gn))return;
      var r=roleOf(o.name);
      if(type==='fish'&&r==='fish'&&!/weight|prep|spice|cut/i.test(gn)&&/fish type/i.test(gn))return;
      var kind=r,slot='side';
      if(type==='fish'&&/fish-cut/i.test(gn)){kind='style';slot='style';}
      else if(type==='fish'&&/fish-prep/i.test(gn)){kind='style';slot='style';}
      else if(type==='fish'&&/fish-spice/i.test(gn)){kind='style';slot='style';}
      else if(/weight/i.test(gn)){kind='style';slot='label';}
      else if(r==='drink'){kind='drink';slot='drink';}
      else if(r==='sauce'){kind='sauce';slot='bottom';}
      else if(r==='chips'){kind='chips';slot='right';}
      else if(r==='ugali'||r==='rice'){kind=r;slot='top';}
      else if(r==='salad'||r==='vegetable'||r==='lettuce'||r==='tomato'||r==='onion'||r==='pickle'){kind='salad';slot='left';}
      else if(r==='cheese'){kind='cheese';slot=sideSlots[sideIdx++%sideSlots.length];}
      else{kind=r==='ingredient'?'side':r;slot=sideSlots[sideIdx++%sideSlots.length];}
      if(type==='bbq'&&kind==='meat')return;
      add(kind,o.name,slot,30+seq*0.01,{optionId:o.id,imageUrl:o.imageUrl,weightGrams:o.weightGrams});
    });
  }
  layers.sort(function(a,b){return a.order-b.order||a.key.localeCompare(b.key);});
  return layers;
}

// ---------- builder modal ----------
var modal=null;
function closeModal(){if(modal&&modal.parentNode)modal.parentNode.removeChild(modal);modal=null;active=null;}
function openBuilder(product,existingLine,editIndex){
  closeModal();
  active={product:product,selected:{},fields:{},halves:{},halfMode:{},quantity:1,tab:0,editIndex:typeof editIndex==='number'?editIndex:-1,lastKeys:[],replayCount:0};
  (product.groups||[]).forEach(function(g){
    active.selected[g.id]=[];active.halves[g.id]={left:[],right:[]};active.halfMode[g.id]=false;
    if(g.groupType==='select'){(g.options||[]).forEach(function(o){if(o.isDefault&&o.available)active.selected[g.id].push(o.id);});}
  });
  if(existingLine){
    active.quantity=existingLine.quantity||1;
    active.fields=JSON.parse(JSON.stringify(existingLine.fields||{}));
    (product.groups||[]).forEach(function(g){
      (existingLine.selectedOptions||[]).forEach(function(id){var f=optOf(product,id);if(f&&f.group.id===g.id){active.selected[g.id].push(id);}});
      if(existingLine.halves&&existingLine.halves[g.id]){active.halves[g.id]=JSON.parse(JSON.stringify(existingLine.halves[g.id]));active.halfMode[g.id]=true;}
    });
  }
  modal=el('div',{'class':'builder-overlay',role:'dialog','aria-modal':'true','aria-label':'Customise '+product.name});
  var sheet=el('div',{'class':'builder-sheet'});
  var close=el('button',{'class':'builder-close',type:'button','aria-label':'Close builder'},'×');
  close.addEventListener('click',closeModal);
  sheet.appendChild(close);
  var stage=el('div',{'class':'plate-stage'});
  var visualStage=el('div',{'class':'visual-stage'});
  var overlay=el('div',{'class':'visual-overlay'});
  visualStage.appendChild(overlay);
  var stageBody=el('div',{'class':'visual-body'});
  visualStage.appendChild(stageBody);
  stage.appendChild(visualStage);
  var controls=el('div',{'class':'stage-controls'});
  var replayBtn=el('button',{'class':'stage-btn',type:'button'},'Replay assembly');
  replayBtn.addEventListener('click',function(){active.lastKeys=[];renderVisual(true);});
  var skipBtn=el('button',{'class':'stage-btn',type:'button'},'Skip animation');
  skipBtn.addEventListener('click',function(){skipAnim=true;active.lastKeys=[];renderVisual(false);showToast('Animations skipped. You can still customise and order.');});
  controls.appendChild(replayBtn);controls.appendChild(skipBtn);
  stage.appendChild(controls);
  var summaryEl=el('p',{'class':'stage-summary','aria-live':'polite'});
  stage.appendChild(summaryEl);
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
      if(g.halfAndHalf&&active.halfMode[g.id])return;
      var ids=active.selected[g.id]||[];
      ids.forEach(function(id){var o=byId(g.options,id);if(o)out.push({group:g,option:o});});
    });
    return out;
  }
  function selectedHalfItems(){
    var out=[];
    (product.groups||[]).forEach(function(g){
      if(g.groupType!=='select'||!g.halfAndHalf||!active.halfMode[g.id])return;
      var h=active.halves[g.id]||{left:[],right:[]};
      ['left','right'].forEach(function(side){
        (h[side]||[]).forEach(function(id){var o=byId(g.options,id);if(o)out.push({group:g,option:o,half:side});});
      });
    });
    return out;
  }
  function unitSubtotal(){
    var total=product.priceMinor;
    selectedItems().forEach(function(x){total+=optionCharge(x.group,x.option);});
    selectedHalfItems().forEach(function(x){total+=halfPrice(optionCharge(x.group,x.option));});
    return total;
  }
  function unitPrice(){return Math.max(0,unitSubtotal()-discountOf(product,unitSubtotal()));}

  // ---- animated stage renderer ----
  function layerClass(layer,visualType){
    var k=layer.kind;
    if(visualType==='burger'||visualType==='hotdog'||visualType==='sandwich'){
      if(k==='bun-bottom')return 'vl vl-bun-bottom';
      if(k==='bun-top')return 'vl vl-bun-top';
      if(k==='bread-bottom')return 'vl vl-bread-bottom';
      if(k==='bread-top')return 'vl vl-bread-top';
      if(k==='sausage')return 'vl vl-sausage';
      if(k==='patty')return 'vl vl-patty';
      if(k==='cheese')return 'vl vl-cheese';
      if(k==='lettuce')return 'vl vl-lettuce';
      if(k==='tomato')return 'vl vl-tomato';
      if(k==='onion')return 'vl vl-onion';
      if(k==='pickle')return 'vl vl-pickle';
      if(k==='mushroom')return 'vl vl-mushroom';
      if(k==='egg')return 'vl vl-egg';
      if(k==='bacon')return 'vl vl-bacon';
      if(k==='filling')return 'vl vl-filling';
      if(k==='vegetable')return 'vl vl-vegetable';
      if(k==='sauce')return 'vl vl-sauce';
      if(k==='topping')return 'vl vl-topping';
      return 'vl vl-extra';
    }
    if(visualType==='pizza')return 'vl vl-'+k;
    if(visualType==='shawarma')return k==='wrap-open'?'vl vl-wrap-open':k==='wrap-fold'?'vl vl-wrap-fold':'vl vl-wrap vl-wrap-'+k;
    if(visualType==='cake')return 'vl vl-'+k+(layer.tier!=null?' vl-tier-'+layer.tier:'');
    if(visualType==='drink')return 'vl vl-lay vl-'+k;
    if(visualType==='dessert')return 'vl vl-'+k;
    if(visualType==='fries')return 'vl vl-'+(k==='fries'?'fries-base':k);
    return 'vl';
  }
  function addLayerNode(parent,layer,visualType,index){
    var node;
    if(visualType==='pizza'&&/^pizza-(meat|veg|topping|extra-cheese)$/.test(layer.kind)){
      node=el('div',{'class':layerClass(layer,visualType)});
      var idx=layer.toppingIndex!=null?layer.toppingIndex:index;
      var angle=(idx*137.5+25)%360;
      var radius=18+((idx%3)*6);
      var rad=angle*Math.PI/180;
      var left=50+Math.cos(rad)*radius;
      var top=50+Math.sin(rad)*radius;
      if(layer.slot==='half-left')left=26+((idx*13)%14);
      if(layer.slot==='half-right')left=58+((idx*13)%14);
      if(layer.slot==='half-left'||layer.slot==='half-right'){top=24+((idx*17)%48);}
      node.setAttribute('style','left:'+left+'%;top:'+top+'%;animation-delay:'+(skipAnim?0:Math.min(index*60,700))+'ms;'+(skipAnim?'animation:none;':''));
      node.title=layer.name;
      if(customImage(layer.imageUrl)){var pim=el('img',{src:layer.imageUrl,alt:layer.name,loading:'lazy'});pim.addEventListener('error',function(){pim.remove();});node.appendChild(pim);}
      else{node.appendChild(el('span',null,layer.name.slice(0,8)));}
      parent.appendChild(node);
      return node;
    }
    if(visualType==='drink'&&layer.kind==='ice'){
      var iceWrap=el('div',{'class':'glass-ice'});
      for(var c=0;c<(layer.cubes||4);c++){var cube=el('div',{'class':'vl vl-ice',style:'animation-delay:'+(skipAnim?0:(index*60+c*45))+'ms;'+(skipAnim?'animation:none;':'')});iceWrap.appendChild(cube);}
      parent.appendChild(iceWrap);
      return iceWrap;
    }
    if(visualType==='drink'&&layer.kind==='glass'){
      return el('div',{'class':'visual-glass'});
    }
    if(visualType==='drink'){
      var heights={fruit:10,flavour:8,milk:9,topping:7,garnish:5};
      var h=layer.kind==='liquid'?drinkLiquidHeight:(heights[layer.kind]||7);
      if(layer.kind==='liquid')drinkBottom=0;
      layer._bottom=drinkBottom;
      drinkBottom+=h;
      node=el('div',{'class':layerClass(layer,visualType)});
      node.setAttribute('style','height:'+h+'%;bottom:'+Math.min(layer._bottom,92)+'%;animation-delay:'+(skipAnim?0:Math.min(index*70,650))+'ms;'+(skipAnim?'animation:none;':''));
      node.title=layer.name;
      if(layer.kind!=='liquid')node.appendChild(el('span',null,layer.name));
      if(customImage(layer.imageUrl)){var dim=el('img',{src:layer.imageUrl,alt:'',loading:'lazy'});dim.addEventListener('error',function(){dim.remove();});node.appendChild(dim);}
      parent.appendChild(node);
      return node;
    }
    node=el('div',{'class':layerClass(layer,visualType)});
    var delay=skipAnim||!animateNow?0:Math.min(index*70,700);
    node.setAttribute('style','animation-delay:'+delay+'ms;'+(skipAnim||!animateNow?'animation:none;':''));
    node.title=layer.name;
    node.setAttribute('data-key',layer.key);
    if(visualType==='cake'&&layer.kind==='cake-layer'){
      var widths=[140,104,74];node.style.width=(layer.tier!=null?widths[Math.min(layer.tier,2)]:140)+'px';
    }
    if(visualType==='cake'&&(layer.kind==='frosting'||layer.kind==='decoration'||layer.kind==='filling'||layer.kind==='inscription')){
      if(layer.kind==='inscription'||layer.kind==='decoration')node.textContent=layer.name;
    }
    if(visualType==='dessert'&&layer.kind==='scoop'){if((index%2)===1)node.style.marginLeft='18px';}
    var plateTypes={fish:1,bbq:1,chicken:1,meal:1,plate:1,generic:1};
    if(plateTypes[visualType]){
      if(layer.kind==='plate')return (parent.appendChild(node),node);
      if(layer.kind==='platter'){node.className='vl vl-platter';parent.appendChild(node);return node;}
      node=el('div',{'class':'vl vl-plate-item slot-'+layer.slot+' vl-'+layer.kind+'-main'});
      var icon=el('span',null,layer.name);
      if(layer.slot==='style'||layer.slot==='label'){icon.textContent='';node.style.display='none';}
      node.appendChild(icon);
      if(customImage(layer.imageUrl)){var pimg=el('img',{src:layer.imageUrl,alt:layer.name,loading:'lazy'});pimg.addEventListener('error',function(){pimg.remove();});node.appendChild(pimg);}
      node.setAttribute('style','animation-delay:'+delay+'ms;'+(skipAnim||!animateNow?'animation:none;':''));
      node.title=layer.name;
      parent.appendChild(node);
      return node;
    }
    if(visualType==='cake'&&(layer.kind==='inscription'||layer.kind==='reference')){parent.appendChild(node);return node;}
    if(layer.kind==='inscription'||layer.kind==='reference'||layer.kind==='text'){return node;}
    if(customImage(layer.imageUrl)){var img=el('img',{'class':'vl-img',src:layer.imageUrl,alt:layer.name,loading:'lazy'});img.addEventListener('error',function(){img.remove();});node.appendChild(img);}
    if(visualType==='pizza'&&/^pizza-(base|sauce|cheese)$/.test(layer.kind)){parent.appendChild(node);return node;}
    if(visualType==='burger'||visualType==='hotdog'||visualType==='sandwich'||visualType==='cake'||visualType==='dessert'||visualType==='fries'||visualType==='shawarma'){
      parent.appendChild(node);return node;
    }
    node.textContent=visualType==='generic'?layer.name:'';
    parent.appendChild(node);
    return node;
  }
  var animateNow=true;
  var layerCount=0;
  var drinkBottom=0;
  var drinkLiquidHeight=72;
  function renderVisual(animate){
    animateNow=!!animate&&!skipAnim;
    visualStage.querySelectorAll('.visual-overlay .vl').forEach(function(n){n.remove();});
    // Animate out removed ingredients by copying them into the overlay first.
    var oldNodes=stageBody.querySelectorAll('[data-key]');
    if(animateNow&&oldNodes.length){
      visualStage.querySelectorAll('.visual-body > .visual-stage,.visual-stage > .visual-body > *').forEach(function(n){n.remove();});
    }
    stageBody.innerHTML='';
    var list=selectedItems();
    var halves=selectedHalfItems();
    var layers=buildLayers(product,list,halves,active.fields);
    layerCount=layers.length;
    if(animateNow){
      var newKeys={};layers.forEach(function(l){newKeys[l.key]=1;});
      var bodyRect=stageBody.getBoundingClientRect();
      oldNodes.forEach(function(old){
        if(newKeys[old.getAttribute('data-key')])return;
        var rect=old.getBoundingClientRect();
        var clone=old.cloneNode(true);
        clone.classList.add('anim-out');
        clone.setAttribute('data-key','ghost');
        clone.removeAttribute('data-key');
        clone.style.position='absolute';
        clone.style.left=(rect.left-bodyRect.left)+'px';
        clone.style.top=(rect.top-bodyRect.top)+'px';
        clone.style.width=rect.width+'px';
        clone.style.height=rect.height+'px';
        clone.style.animationDelay='0ms';
        overlay.appendChild(clone);
        window.setTimeout(function(){if(clone.parentNode)clone.parentNode.removeChild(clone);},280);
      });
    }
    var visualType=product.builderType||'plate';
    var container;
    if(visualType==='burger'){container=el('div',{'class':'visual-burger'});}
    else if(visualType==='pizza'){container=el('div',{'class':'visual-pizza'});}
    else if(visualType==='shawarma'){container=el('div',{'class':'visual-wrap'});}
    else if(visualType==='cake'){container=el('div',{'class':'visual-cake-wrap'});var cakeStack=el('div',{'class':'visual-cake'});container.appendChild(cakeStack);container=container;}
    else if(visualType==='drink'){var glassWrap=el('div');container=glassWrap;}
    else if(visualType==='dessert'){container=el('div',{'class':'visual-dessert'});}
    else if(visualType==='hotdog'){container=el('div',{'class':'visual-hotdog'});}
    else if(visualType==='fries'){container=el('div',{'class':'visual-fries'});}
    else if(visualType==='sandwich'){container=el('div',{'class':'visual-sandwich'});}
    else{container=el('div',{'class':'visual-plate-wrap'});}
    if(visualType==='cake'){stageBody.appendChild(container);}
    else if(visualType==='drink'){stageBody.appendChild(container);}
    else{stageBody.appendChild(container);}
    var parent=container;
    if(visualType==='cake')parent=container.querySelector('.visual-cake');
    if(visualType==='drink'){
      var glass=null;
      layers.forEach(function(layer,idx){
        if(layer.kind==='glass'){glass=el('div',{'class':'visual-glass'});container.appendChild(glass);return;}
      });
      if(!glass){glass=el('div',{'class':'visual-glass'});container.appendChild(glass);}
      var extraHeights={fruit:10,flavour:8,milk:9,topping:7,garnish:5};
      var extrasTotal=0;
      layers.forEach(function(layer){if(layer.kind!=='glass'&&layer.kind!=='ice'&&layer.kind!=='liquid')extrasTotal+=extraHeights[layer.kind]||7;});
      drinkLiquidHeight=Math.max(34,92-extrasTotal);
      drinkBottom=0;
      var drinkIndex=0;
      layers.forEach(function(layer,idx){
        if(layer.kind==='glass')return;
        var node=addLayerNode(glass,layer,visualType,drinkIndex);
        if(layer.kind!=='ice'&&node&&layer.kind!=='inscription')drinkIndex++;
      });
    }else if(visualType==='pizza'){
      var pIndex=0;
      layers.forEach(function(layer,idx){
        if(/^pizza-(meat|veg|topping|extra-cheese)$/.test(layer.kind)){layer.toppingIndex=pIndex++;}
      });
      layers.forEach(function(layer,idx){addLayerNode(container,layer,visualType,idx);});
    }else if(visualType==='shawarma'){
      var wrapStack=el('div',{'class':'visual-wrap'});
      // keep absolute wrap layers inside container; add fill layers into inner stack
      layers.forEach(function(layer,idx){
        if(layer.kind==='wrap-open'||layer.kind==='wrap-fold'){addLayerNode(container,layer,visualType,idx);}
      });
      layers.forEach(function(layer,idx){
        if(layer.kind!=='wrap-open'&&layer.kind!=='wrap-fold')addLayerNode(container,layer,visualType,idx);
      });
    }else{
      layers.forEach(function(layer,idx){addLayerNode(parent,layer,visualType,idx);});
    }
    // Always show a readable selection summary, including when images fail.
    summaryEl.textContent=layers.length?'Selection: '+layers.map(function(l){return l.name+(l.half?' ('+l.half+' half)':'');}).join(' · '):'Select options to start building '+product.name+'.';
    active.lastKeys=layers.map(function(l){return l.key;});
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
  function refresh(){renderVisual(true);renderPanel();renderBreakdown();renderFooter();}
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
    refresh();
  }
  function setHalfMode(g,on){
    active.halfMode[g.id]=on;
    if(on){active.selected[g.id]=[];}
    else{active.halves[g.id]={left:[],right:[]};}
    msg.textContent='';
    refresh();
  }
  function toggleHalf(g,o,side){
    if(!o.available)return;
    var h=active.halves[g.id]||{left:[],right:[]};
    var other=side==='left'?'right':'left';
    var list=h[side]||[];
    var at=list.indexOf(o.id);
    if(at>=0){list.splice(at,1);}
    else{
      if((h[other]||[]).indexOf(o.id)>=0){msg.textContent=o.name+' is already on the '+other+' half. Remove it there first.';return;}
      var max=Math.max(1,g.maxSelect||g.options.length);
      if(list.length>=max){msg.textContent='You can choose up to '+max+' in '+g.name+' per half.';return;}
      list.push(o.id);
    }
    h[side]=list;active.halves[g.id]=h;msg.textContent='';
    refresh();
  }
  function renderPanel(){
    panel.innerHTML='';
    var g=(product.groups||[])[active.tab];
    if(!g)return;
    if(g.halfAndHalf&&g.groupType==='select'){
      var modeRow=el('div',{'class':'half-toggle'});
      var wholeBtn=el('button',{'class':'group-tab'+(!active.halfMode[g.id]?' active':''),type:'button','aria-pressed':!active.halfMode[g.id]?'true':'false'},'Whole pizza');
      var halfBtn=el('button',{'class':'group-tab'+(active.halfMode[g.id]?' active':''),type:'button','aria-pressed':active.halfMode[g.id]?'true':'false'},'Half & half');
      wholeBtn.addEventListener('click',function(){setHalfMode(g,false);});
      halfBtn.addEventListener('click',function(){setHalfMode(g,true);});
      modeRow.appendChild(wholeBtn);modeRow.appendChild(halfBtn);
      panel.appendChild(modeRow);
    }
    if(g.groupType==='select'&&g.halfAndHalf&&active.halfMode[g.id]){
      panel.appendChild(el('p',{'class':'group-hint'},'Choose toppings for each half. Half portions cost half of the option price.'));
      var hgrid=el('div',{'class':'option-grid'});
      var current=active.halves[g.id]||{left:[],right:[]};
      (g.options||[]).forEach(function(o){
        var card=el('div',{'class':'option-card half-option'+(o.available?'':' disabled')});
        if(o.imageUrl){var him=el('img',{src:o.imageUrl,alt:'',loading:'lazy'});him.addEventListener('error',function(){him.remove();});card.appendChild(him);}
        var htxt=el('span',{'class':'option-text'});
        htxt.appendChild(el('strong',null,o.name));
        htxt.appendChild(el('small',null,optionCharge(g,o)>0?'+'+money(halfPrice(optionCharge(g,o)))+' per half':'Included'));
        card.appendChild(htxt);
        var sideRow=el('div',{'class':'half-actions'});
        ['left','right'].forEach(function(side){
          var on=(current[side]||[]).indexOf(o.id)>=0;
          var sb=el('button',{'class':'half-btn'+(on?' selected':''),type:'button','aria-pressed':on?'true':'false'},side==='left'?'Left half':'Right half');
          if(!o.available)sb.setAttribute('disabled','disabled');
          sb.addEventListener('click',function(){toggleHalf(g,o,side);});
          sideRow.appendChild(sb);
        });
        card.appendChild(sideRow);
        hgrid.appendChild(card);
      });
      panel.appendChild(hgrid);
      return;
    }
    var isWeight=g.pricingMode==='weight';
    var hint=el('p',{'class':'group-hint'},g.groupType==='select'
      ? (g.required?'Required · ':'Optional · ')+(g.multiple?('choose up to '+Math.max(1,g.maxSelect)):'choose one')+(isWeight?' · priced per kg':'')
      : (g.groupType==='date'?'Choose a date':'Enter a short message'));
    panel.appendChild(hint);
    if(g.groupType==='select'){
      var grid=el('div',{'class':'option-grid'});
      (g.options||[]).forEach(function(o){
        var chosen=(active.halfMode[g.id]?(active.halves[g.id][g.id]||[]):[]).indexOf(o.id)>=0;
        if(!g.halfAndHalf)chosen=(active.selected[g.id]||[]).indexOf(o.id)>=0;
        if(g.halfAndHalf&&!active.halfMode[g.id])chosen=(active.selected[g.id]||[]).indexOf(o.id)>=0;
        var b=el('button',{'class':'option-card'+(chosen?' selected':'')+(o.available?'':' disabled'),type:'button','aria-pressed':chosen?'true':'false'});
        if(!o.available)b.setAttribute('disabled','disabled');
        if(o.imageUrl){var im=el('img',{src:o.imageUrl,alt:'',loading:'lazy'});im.addEventListener('error',function(){im.remove();});b.appendChild(im);}
        var txt=el('span',{'class':'option-text'});
        txt.appendChild(el('strong',null,o.name));
        var charge=optionCharge(g,o);
        var small=charge>0?'+'+money(charge)+(isWeight?' ('+money(o.priceMinor)+'/kg)':''):(isWeight&&o.weightGrams?'Portion '+o.weightGrams+' g':'Included');
        txt.appendChild(el('small',null,small));
        b.appendChild(txt);
        b.addEventListener('click',function(){toggleOption(g,o);});
        grid.appendChild(b);
      });
      panel.appendChild(grid);
    }else{
      var input=el('input',{type:g.groupType==='date'?'date':'text',placeholder:g.groupType==='date'?'Select date':'e.g. Happy Birthday',value:active.fields[g.id]||''});
      input.setAttribute('aria-label',g.name);
      input.addEventListener('input',function(){active.fields[g.id]=input.value;renderVisual(false);renderBreakdown();renderFooter();});
      panel.appendChild(input);
      if(/cake/i.test(product.builderType||'')&&/reference/i.test(g.id+g.name)){
        var fileInput=el('input',{type:'file',accept:'image/*'});
        fileInput.addEventListener('change',function(){var f=fileInput.files&&fileInput.files[0];if(f){active.fields[g.id]='Reference: '+f.name;input.value=active.fields[g.id];renderBreakdown();showToast('Reference image noted with your order.');}});
        panel.appendChild(el('p',{'class':'group-hint'},'Optional reference image (file name is saved with your order).'));
        panel.appendChild(fileInput);
      }
    }
  }
  function renderBreakdown(){
    breakdown.innerHTML='';
    var rows=[];
    rows.push(['Base price',product.priceMinor,false]);
    selectedItems().forEach(function(x){rows.push([x.group.name+': '+x.option.name,optionCharge(x.group,x.option),false]);});
    selectedHalfItems().forEach(function(x){rows.push([x.group.name+' ('+x.half+' half): '+x.option.name,halfPrice(optionCharge(x.group,x.option)),false]);});
    (product.groups||[]).forEach(function(g){
      if(g.groupType==='select')return;
      var v=(active.fields[g.id]||'').trim();if(v)rows.push([g.name+': '+v,0,false]);
    });
    rows.forEach(function(r){
      var row=el('div',{'class':'price-line'});
      row.appendChild(el('span',null,r[0]));
      row.appendChild(el('span',null,r[1]>0?'+'+money(r[1]):money(r[1])));
      breakdown.appendChild(row);
    });
    var sub=unitSubtotal();var disc=discountOf(product,sub);
    if(disc>0){var dr=el('div',{'class':'price-line'});dr.appendChild(el('span',null,'Discount'));dr.appendChild(el('span',null,'-'+money(disc)));breakdown.appendChild(dr);}
    var totalRow=el('div',{'class':'price-line total'});
    totalRow.appendChild(el('strong',null,'Total per item'));
    totalRow.appendChild(el('strong',null,money(unitPrice())));
    breakdown.appendChild(totalRow);
  }
  function validate(){
    var groups=product.groups||[];
    for(var i=0;i<groups.length;i++){
      var g=groups[i];
      if(g.groupType==='select'&&g.halfAndHalf&&active.halfMode[g.id]){
        var hh=active.halves[g.id]||{left:[],right:[]};
        var ln=(hh.left||[]).length,rn=(hh.right||[]).length,hmax=Math.max(1,g.maxSelect);
        if(ln>hmax)return 'Choose at most '+hmax+' in '+g.name+' for the left half.';
        if(rn>hmax)return 'Choose at most '+hmax+' in '+g.name+' for the right half.';
        var total=ln+rn;
        if(total===0&&g.required)return g.name+' is required.';
        if(total<g.minSelect)return 'Choose at least '+g.minSelect+' in '+g.name+'.';
      }else if(g.groupType==='select'){
        var n=(active.selected[g.id]||[]).length;
        if(g.required&&n===0)return g.name+' is required.';
        if(n<g.minSelect)return 'Choose at least '+g.minSelect+' in '+g.name+'.';
        if(n>Math.max(1,g.maxSelect))return 'Choose at most '+g.maxSelect+' in '+g.name+'.';
      }else{
        var v=(active.fields[g.id]||'').trim();
        if(g.required&&!v)return g.name+' is required.';
        if(g.groupType==='date'&&v&&!/^\d{4}-\d{2}-\d{2}$/.test(v))return 'Enter a valid date for '+g.name+'.';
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
    var add=el('button',{'class':'btn-sun',type:'button'},(active.editIndex>=0?'Save changes · ':'Add to cart · ')+money(unitPrice()*active.quantity));
    add.style.marginTop='0';add.style.flex='1';
    add.addEventListener('click',function(){
      var problem=validate();if(problem){msg.textContent=problem;return;}
      var fields={};(product.groups||[]).forEach(function(g){if(g.groupType!=='select'){var v=(active.fields[g.id]||'').trim();if(v)fields[g.id]=v;}});
      var selectedIds=[];selectedItems().forEach(function(x){selectedIds.push(x.option.id);});
      var halves={};(product.groups||[]).forEach(function(g){
        if(g.groupType!=='select'||!g.halfAndHalf||!active.halfMode[g.id])return;
        var h=active.halves[g.id]||{left:[],right:[]};
        if((h.left||[]).length||(h.right||[]).length)halves[g.id]={left:(h.left||[]).slice(),right:(h.right||[]).slice()};
      });
      var line={productId:product.id,name:product.name,imageUrl:product.imageUrl,quantity:active.quantity,selectedOptions:selectedIds,fields:fields,halves:halves,unitMinor:unitPrice()};
      if(active.editIndex>=0&&cart[active.editIndex]){cart[active.editIndex]=line;showToast('Updated '+product.name);}
      else{cart.push(line);showToast('Added '+product.name+' to your cart');}
      updateBadge();renderCartPanel();
      closeModal();
    });
    row.appendChild(add);
    footer.appendChild(row);
  }
  renderVisual(active.editIndex>=0);renderTabs();renderPanel();renderBreakdown();renderFooter();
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
    controls.appendChild(minus);controls.appendChild(num);controls.appendChild(plus);
    info.appendChild(controls);
    var actions=el('div',{'class':'cart-actions'});
    if(product&&product.groups&&product.groups.length){
      var edit=el('button',{'class':'link-btn',type:'button'},'Edit');
      edit.addEventListener('click',function(){closeCart();openBuilder(product,line,index);});
      actions.appendChild(edit);
    }
    var dup=el('button',{'class':'link-btn',type:'button'},'Duplicate');
    dup.addEventListener('click',function(){var copy=JSON.parse(JSON.stringify(line));cart.push(copy);updateBadge();renderCartPanel();});
    var rm=el('button',{'class':'link-btn',type:'button'},'Remove');
    rm.addEventListener('click',function(){cart.splice(index,1);updateBadge();renderCartPanel();});
    actions.appendChild(dup);actions.appendChild(rm);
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
    var payload={customerName:name.value,customerPhone:phone.value,items:cart.map(function(l){return {menuItemId:l.productId,quantity:l.quantity,selectedOptions:l.selectedOptions,fields:l.fields,halves:l.halves||{}};})};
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
    var payload={customerName:name.value,customerPhone:phone.value,fulfilment:fulfilment.value,deliveryAddress:fulfilment.value==='delivery'?address.value:null,deliveryArea:fulfilment.value==='delivery'&&area?area.value:null,notes:notes.value,items:cart.map(function(l){return {menuItemId:l.productId,quantity:l.quantity,selectedOptions:l.selectedOptions,fields:l.fields,halves:l.halves||{}};})};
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
