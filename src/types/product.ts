export type ProductStatus = "AVAILABLE" | "PRE_ORDER" | "SOLD_OUT";
 
export interface Product {
  product_id?: string;
  category_id: string;
  title: string;
  type: string;
  price: number;
  delivery_type: "DIGITAL" | "PHYSICAL";
  status?: ProductStatus;
  ships_on: string;
  image_url: string;
  availability_note: string;
  description: string[];
  href: string;
  created_at?: string;
  updated_at?: string;
}