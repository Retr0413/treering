const orders = [];

export const list = () => orders.filter(order => order.status === 'active');

export function add(input) {
  const { item, quantity } = input ?? {};
  if (typeof item !== 'string' || !item.trim()) return { error: '品名を入れてください' };
  if (!Number.isInteger(quantity) || quantity < 1) return { error: '数量は1以上の整数で入れてください' };
  const order = { id: orders.length + 1, item: item.trim(), quantity, status: 'active' };
  orders.push(order);
  return order;
}

export function cancel(id) {
  const order = orders.find(order => order.id === id);
  if (order) order.status = 'cancelled';
  return order;
}
