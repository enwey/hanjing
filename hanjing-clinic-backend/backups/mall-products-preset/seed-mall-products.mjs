import 'dotenv/config';
import { get, run, closePool } from '../db.js';

const MALL_PRODUCTS = [
  {
    name: '定制式可调舌型阻鼾器 HJ-MAD-03',
    category: 'device',
    image_url: '/uploads/admin/images/products/prod-hj-mad-03.jpg',
    price: 298000,
    original_price: 368000,
    description: '针对中轻度阻塞性睡眠呼吸暂停(OSAHS)及顽固打鼾设计，采用食品级高分子材质，下颌前移微调精度达0.5mm，佩戴舒适贴合。',
    stock: 120,
    is_distribution: 1,
    commission_rate: 0.12,
    status: 'on'
  },
  {
    name: '便携式家用睡眠呼吸初筛仪',
    category: 'device',
    image_url: '/uploads/admin/images/products/prod-sleep-monitor.jpg',
    price: 69900,
    original_price: 89900,
    description: '指夹式便携血氧与脉率夜间连续监测仪，整夜记录睡眠血氧波动、打鼾及呼吸暂停趋势，居家即可完成睡眠初步筛查。',
    stock: 80,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '医用硅胶防磨牙防打鼾牙套（标准款）',
    category: 'device',
    image_url: '/uploads/admin/images/products/prod-silicone-guard.jpg',
    price: 16800,
    original_price: 22800,
    description: '食品级柔软医用硅胶材质，前部呼吸导气槽设计，有效缓解夜间张口打鼾与磨牙磨损，免取模即戴。',
    stock: 200,
    is_distribution: 1,
    commission_rate: 0.10,
    status: 'on'
  },
  {
    name: '鼻腔扩张器防鼾通气夹（4只装）',
    category: 'device',
    image_url: '/uploads/admin/images/products/prod-nasal-dilator.jpg',
    price: 3900,
    original_price: 5900,
    description: '4种梯度尺寸透明医用硅胶鼻扩张器，物理支撑鼻瓣膜改善鼻腔通气量，附带磨砂便携收纳盒。',
    stock: 350,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '牙套泡腾清洁片（薄荷味 30片/盒）',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-tablets-30.jpg',
    price: 1990,
    original_price: 2990,
    description: '活性氧温和除菌配方，5分钟快速溶解，有效去除牙套、保持器及阻鼾器表面99.9%常见口腔细菌与异味，不损伤金属螺钉与树脂基托。',
    stock: 600,
    is_distribution: 1,
    commission_rate: 0.10,
    status: 'on'
  },
  {
    name: '牙套泡腾清洁片便携装（6片/盒）',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-tablets-6.jpg',
    price: 490,
    original_price: 690,
    description: '独立铝箔小袋包装，薄荷清新配方，出差旅行随身携带，适用于阻鼾器、隐形矫治器、保持器及义齿日常清洁。',
    stock: 1000,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '阻鼾器/牙套专用除菌浸泡清洗盒',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-soak-box.jpg',
    price: 2490,
    original_price: 3900,
    description: '自带可提拉沥水滤篮，浸泡清洗无需手触清洁液，密封防漏杯盖设计，搭配清洁泡腾片使用更洁净卫生。',
    stock: 300,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '牙套保持器便携透气收纳盒（带镜）',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-storage-case.jpg',
    price: 1590,
    original_price: 2500,
    description: '哑光磨砂外壳，内置高清小镜子及多向透气孔，有效防潮防异味，轻松收纳阻鼾器或隐形牙套。',
    stock: 400,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '医用级牙套清洁刷（双头软毛）',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-cleaning-brush.jpg',
    price: 1290,
    original_price: 1990,
    description: '大刷头清理表面污垢，尖头细密软毛深入阻鼾器与保持器缝隙，不刮伤高分子材质表面。',
    stock: 500,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '人体工学护颈止鼾记忆棉枕',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-memory-pillow.jpg',
    price: 26900,
    original_price: 36900,
    description: '分区承托颈椎曲度，科学引导侧睡与仰卧气道自然伸展，减少气道塌陷打鼾，透气亲肤针织枕套可拆洗。',
    stock: 150,
    is_distribution: 1,
    commission_rate: 0.08,
    status: 'on'
  },
  {
    name: '温和防敏闭口贴/防张口呼吸贴（30贴/盒）',
    category: 'accessory',
    image_url: '/uploads/admin/images/products/prod-mouth-tape.jpg',
    price: 2290,
    original_price: 3500,
    description: '医用低敏透气胶布，温和辅助夜间鼻呼吸训练，减少晨起口干舌燥与张口打鼾现象。',
    stock: 450,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  },
  {
    name: '三晚居家睡眠呼吸监测与专家评估套餐',
    category: 'service',
    image_url: '/uploads/admin/images/products/prod-sleep-service.jpg',
    price: 19900,
    original_price: 29900,
    description: '包含线上嗜睡评分评估、连续三晚睡眠呼吸声学/血氧监测报告解读，以及门诊专家一对一阻鼾器适配评估服务。',
    stock: 9999,
    is_distribution: 0,
    commission_rate: 0,
    status: 'on'
  }
];

async function main() {
  let created = 0;
  let updated = 0;
  for (const item of MALL_PRODUCTS) {
    const existing = await get(
      'SELECT id FROM products WHERE name = ? AND deleted_at IS NULL LIMIT 1',
      [item.name]
    );
    const galleryJson = JSON.stringify([item.image_url]);
    if (existing) {
      await run(
        `UPDATE products
         SET category = ?, image_url = ?, gallery_urls = ?, price = ?, original_price = ?,
             description = ?, stock = ?, is_distribution = ?, commission_rate = ?,
             commission_rate_level1 = ?, status = ?
         WHERE id = ?`,
        [
          item.category, item.image_url, galleryJson, item.price, item.original_price,
          item.description, item.stock, item.is_distribution, item.commission_rate,
          item.commission_rate, item.status, existing.id
        ]
      );
      updated += 1;
    } else {
      await run(
        `INSERT INTO products (
           name, category, image_url, gallery_urls, price, original_price,
           description, stock, sales_count, is_distribution, commission_rate,
           commission_rate_level1, commission_rate_level2, status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, ?)`,
        [
          item.name, item.category, item.image_url, galleryJson, item.price, item.original_price,
          item.description, item.stock, item.is_distribution, item.commission_rate,
          item.commission_rate, item.status
        ]
      );
      created += 1;
    }
  }
  console.log(`Seeded mall products: created=${created}, updated=${updated}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
