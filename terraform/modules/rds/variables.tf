variable "name" { type = string }
variable "vpc_id" { type = string }
variable "private_subnet_ids" { type = list(string) }
variable "application_cidr_blocks" { type = list(string) }
variable "instance_class" { type = string }
variable "multi_az" { type = bool }
variable "deletion_protection" { type = bool }
variable "tags" { type = map(string) }
