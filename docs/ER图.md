# 核心实体与关系 (ER 模型)

# 校园二手交易平台 · 核心实体与关系

> 梳理四个核心实体 User / Item / Order / Message 及其之间的关系,作为数据库建模与接口设计的起点。
> 

## 一、实体一览

<aside>
🧩

四个核心实体:**User**(用户)、**Item**(商品)、**Order**(订单)、**Message**(消息)。

</aside>

### User 用户

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | PK | 用户主键 |
| openId | string | 微信 openId,唯一 |
| nickname | string | 昵称 |
| avatar | string | 头像 URL |
| contact | string | 联系方式(手机/微信号) |
| role | enum | buyer / seller / admin(同一人可同时是买家和卖家) |
| createdAt | datetime | 注册时间 |

### Item 商品

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | PK | 商品主键 |
| sellerId | FK → [User.id](http://User.id) | 发布者 |
| title | string | 商品名称 |
| category | string | 类别 |
| condition | enum | 成色(全新/9 成新/...) |
| price | decimal | 价格 |
| description | text | 描述 |
| images | string[] | 图片 URL 列表 |
| status | enum | 在售 / 交易中 / 已售出 / 已下架 |
| createdAt | datetime | 发布时间 |

### Order 订单

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | PK | 订单主键 |
| itemId | FK → [Item.id](http://Item.id) | 交易商品 |
| buyerId | FK → [User.id](http://User.id) | 买家 |
| sellerId | FK → [User.id](http://User.id) | 卖家(冗余,便于查询) |
| status | enum | 待确认 / 交易中 / 已完成 / 已关闭 |
| createdAt | datetime | 下单时间 |
| updatedAt | datetime | 最近状态变更 |

### Message 消息

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | PK | 消息主键 |
| senderId | FK → [User.id](http://User.id) | 发送者 |
| receiverId | FK → [User.id](http://User.id) | 接收者 |
| itemId | FK → [Item.id](http://Item.id)(可空) | 关联商品 |
| orderId | FK → [Order.id](http://Order.id)(可空) | 关联订单 |
| content | text | 消息内容 |
| createdAt | datetime | 发送时间 |

## 二、实体关系

| 关系 | 基数 | 说明 |
| --- | --- | --- |
| User — Item | 1 : N | 一个用户(卖家)可以发布多个商品;一个商品只属于一个卖家 |
| User — Order (买家) | 1 : N | 一个用户作为买家可以有多个订单 |
| User — Order (卖家) | 1 : N | 一个用户作为卖家可以有多个订单 |
| Item — Order | 1 : N* | 一个商品可能经历多次下单尝试(前序订单取消后重新下单),但同一时刻只能有一条"进行中"的订单 |
| User — Message | 1 : N | 一个用户可以发送/接收多条消息 |
| Item — Message | 1 : N | 围绕某个商品产生的咨询/沟通消息 |
| Order — Message | 1 : N | 与某个订单相关的沟通消息 |

## 三、ER 图

```mermaid
erDiagram
	USER ||--o{ ITEM : "发布"
	USER ||--o{ ORDER : "作为买家下单"
	USER ||--o{ ORDER : "作为卖家接单"
	ITEM ||--o{ ORDER : "被下单"
	USER ||--o{ MESSAGE : "发送"
	USER ||--o{ MESSAGE : "接收"
	ITEM ||--o{ MESSAGE : "围绕商品沟通"
	ORDER ||--o{ MESSAGE : "围绕订单沟通"

	USER {
		string id PK
		string openId
		string nickname
		string contact
		string role
	}
	ITEM {
		string id PK
		string sellerId FK
		string title
		string category
		decimal price
		string status
	}
	ORDER {
		string id PK
		string itemId FK
		string buyerId FK
		string sellerId FK
		string status
	}
	MESSAGE {
		string id PK
		string senderId FK
		string receiverId FK
		string itemId FK
		string orderId FK
		string content
	}
```

## 四、关系示意(直观版)

```mermaid
flowchart LR
	U["User<br>买家/卖家/管理员"]
	I["Item<br>商品"]
	O["Order<br>订单"]
	M["Message<br>消息"]

	U -- "发布 (1:N)" --> I
	U -- "下单 (1:N,作为买家)" --> O
	I -- "被下单 (1:N)" --> O
	U -- "发送/接收 (1:N)" --> M
	I -. "关联 (可空)" .-> M
	O -. "关联 (可空)" .-> M
```

<aside>
💡

备注:MVP 阶段 **Message 暂不实现**(买卖双方通过预留联系方式沟通),此处保留实体定义以便二期扩展站内 IM 时直接接入。

</aside>